<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/web/public/brand/logo-dark.png">
    <img src="src/web/public/brand/logo-light.png" alt="Absolute Desk" height="64">
  </picture>
</p>

# Absolute Desk

**One Desk. Every Solution.**

Absolute Desk is a self-hosted enterprise service management platform for IT support: incidents, service requests, approvals, SLAs, knowledge base, asset references, notifications and reporting, with Microsoft Entra ID single sign-on. It runs on Docker Engine with PostgreSQL and keeps all data on your own infrastructure.

Part of the Absolute product family by Kasadara.

## What is included

| Area | Highlights |
|---|---|
| Tickets | Incidents, service, access and asset requests; priority matrix; explicit workflow; claim, assign, transfer; internal notes; attachments; follow-ups |
| Approvals | Manager or designated approver, no self-approval (administrators included), administrator queue for missing approvers, reminders, re-approval on material change |
| SLA | Business-hours calendars, holidays, pause on hold or awaiting employee, warnings at 80 percent, breaches, escalation to team leads |
| Self-service | Service catalog, knowledge base with drafts and revisions, in-app and email notifications, feedback |
| Operations | Role dashboards, reports with CSV export, audit log, system health, durable background jobs |
| White-labeling | Runtime branding (names, logos, colors, light and dark themes, emails, print), preview, publish, rollback, import and export, without rebuilding |
| Security | Entra ID OIDC with PKCE, server-side sessions, CSRF protection, record-level authorization, strict CSP with Trusted Types, content-checked uploads, append-only audit trail |

## Repository layout

| Path | Contents |
|---|---|
| `src/server` | Node.js (TypeScript, Fastify) API, background worker, SQL migrations |
| `src/web` | Browser client (vanilla TypeScript, Absolute UI, Vite) |
| `src/shared` | Types shared by server and client |
| `tests` | Unit, PostgreSQL integration and Playwright browser tests; test-only identity provider |
| `docs` | Architecture, deployment, operations, white-labeling, testing, plan, decisions, status, release readiness |
| `dist` | Production deployment kit: Compose file, NGINX, backups, secrets helper, sample brands, SBOM, notices |
| `site` | Static product website (see [site/README.md](site/README.md)) |

## Quick start on a workstation (Linux or WSL2, test sign-in)

Requires only Docker Engine with the Compose plugin. Sign-in uses a test-only page with demo users instead of Microsoft Entra ID.

```sh
git clone https://github.com/kasadara-labs/Absolute-Desk.git
cd Absolute-Desk
docker compose -f compose.local.yaml up -d --build
```

Open http://localhost:3000, choose "Sign in", then pick a demo user. "Asha Admin" is the administrator; "Arjun Agent", "Meera Manager", "Ravi Employee" and "Priya Employee" start as employees (assign roles and teams in Administration). Stop with `docker compose -f compose.local.yaml down` (add `-v` to delete the data).

## Production deployment

Build the image and follow [dist/README.md](dist/README.md) and [docs/deployment.md](docs/deployment.md):

```sh
docker build --target runtime -t absolute-desk:0.1.0 .
cd dist && ./scripts/init-secrets.sh && cp .env.example .env   # then edit .env and secrets
docker compose up -d
```

## Tests

```sh
docker compose -f compose.test.yaml run --rm runner npm test            # unit + integration (real PostgreSQL)
docker compose -f compose.test.yaml up -d desk
docker compose -f compose.test.yaml run --rm runner npm run test:e2e    # browser workflows
docker compose -f compose.test.yaml down -v
```

## Documentation

- [Architecture and data model](docs/architecture.md)
- [Deployment guide (Entra ID, SMTP, TLS, bootstrap administrator)](docs/deployment.md)
- [Operations guide (backup, restore, upgrade, logs, health)](docs/operations.md)
- [White-labeling guide](docs/white-labeling.md)
- [Testing guide](docs/testing.md)
- [Implementation plan](docs/IMPLEMENTATION_PLAN.md), [decisions](docs/DECISIONS.md), [status](docs/IMPLEMENTATION_STATUS.md), [release readiness](docs/RELEASE_READINESS.md)

## License

Apache License 2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
