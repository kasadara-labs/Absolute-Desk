# Testing guide

| Layer | Tool | Location | Needs |
|---|---|---|---|
| Unit | Vitest | `tests/unit` | nothing |
| Integration | Vitest + real PostgreSQL + test OIDC provider | `tests/integration` | Docker (a disposable PostgreSQL container is started automatically) |
| Browser end to end | Playwright (Chromium) | `tests/e2e` | a running application with the test identity provider |

The test identity provider (`tests/support/mock-oidc.ts`) implements the Entra v2.0 endpoints used by the app (discovery, authorize with PKCE, token, JWKS, logout). It exists only in the test image and is never part of the production image. Integration tests sign in through the full OIDC code flow; there is no authentication bypass in the application.

## In Docker (no host Node.js or PostgreSQL)

```sh
docker compose -f compose.test.yaml build
docker compose -f compose.test.yaml run --rm runner npm test
docker compose -f compose.test.yaml run --rm runner npm run test:coverage
docker compose -f compose.test.yaml up -d desk
docker compose -f compose.test.yaml run --rm runner npm run test:e2e
docker compose -f compose.test.yaml run --rm runner sh -c "npm run lint && npm run typecheck && npm run licenses"
docker compose -f compose.test.yaml down -v
```

Behind a TLS-inspecting proxy: `EXTRA_CA_FILE=/path/ca.pem docker compose -f compose.test.yaml build`.

## Local development (optional, with Node.js 24)

```sh
npm ci
docker run -d --name ad-dev-db -e POSTGRES_PASSWORD=dev -e POSTGRES_USER=desk -e POSTGRES_DB=absolute_desk -p 127.0.0.1:55432:5432 postgres:18.7-alpine
npx tsx tests/support/run-mock-idp.ts &      # test-only sign-in page at http://127.0.0.1:4010
npm run build:web
ABSOLUTE_DESK_ENV=development ABSOLUTE_DESK_PUBLIC_BASE_URL=http://localhost:3000 \
ABSOLUTE_DESK_DATABASE_URL=postgres://desk:dev@127.0.0.1:55432/absolute_desk \
ABSOLUTE_DESK_OIDC_TENANT_ID=11111111-2222-3333-4444-555555555555 \
ABSOLUTE_DESK_OIDC_ISSUER=http://127.0.0.1:4010/11111111-2222-3333-4444-555555555555/v2.0 \
ABSOLUTE_DESK_OIDC_ALLOW_INSECURE_ISSUER=true ABSOLUTE_DESK_OIDC_CLIENT_ID=absolute-desk-dev \
ABSOLUTE_DESK_OIDC_CLIENT_SECRET=dev-only-secret ABSOLUTE_DESK_DATA_DIR=/tmp/ad-data \
ABSOLUTE_DESK_BOOTSTRAP_ADMIN_OBJECT_IDS=00000000-0000-4000-8000-00000000ad01 ABSOLUTE_DESK_RUN_WORKER_IN_APP=true \
npx tsx src/server/main.ts
```

Open http://localhost:3000 and pick a demo user on the test sign-in page ("Asha Admin" is the bootstrap administrator). `ABSOLUTE_DESK_OIDC_ALLOW_INSECURE_ISSUER` is refused when `ABSOLUTE_DESK_ENV=production`.

## Demo data for manual review

With the local evaluation stack running (`docker compose -f compose.local.yaml up -d`), load sample users, teams, tickets in every workflow state and knowledge articles:

```bash
node tests/support/seed-demo.mjs
```

The script signs in through the test identity provider and uses the public API only. It refuses to run against any host other than localhost. Run it once on a fresh database; to start over, run `docker compose -f compose.local.yaml down -v` first.

## Deterministic time

The application takes a clock function; integration tests set it explicitly (for example Monday 10:30 IST) and SLA, auto-close and reminder jobs are called with explicit instants. Business-time unit tests cover weekends, holidays, boundaries, DST and 24x7 calendars.

## Load test

`docs/evidence/load-test-2026-12-03.txt` records a run with 10,035 tickets and 25 concurrent clients. The script is `tests/support/load-test.mjs`.
