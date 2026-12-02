# Release readiness: 0.1.0

Date: 2026-12-03. Environment for all evidence: Linux x86-64 container host, 2 vCPU, 7 GB RAM, Docker 29.9, Node.js 24.23.0 (image) and 22.23 (host tests), PostgreSQL 18.7, Chromium headless shell 159.

## Readiness verdict

| Level | Status |
|---|---|
| Code complete (mandatory features) | Yes |
| Locally verified (automated tests, fresh deployment, restore) | Yes |
| Production deployment ready | **No, pending**: real Entra ID sign-in and SMTP delivery in the target environment; organizational confirmation of SLA and approval defaults |

## Commands and results

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | 0 problems |
| Type check | `npm run typecheck` | 0 errors (strict) |
| Unit and integration | `npm test` (and in Docker via `compose.test.yaml`) | 6 files, 69 tests passed, 0 skipped |
| Coverage | `npm run test:coverage` | statements 80.6%, branches 68.4%, functions 82.4%, lines 86.9%; business-time 96%, SLA 93%, approvals 87%, ticket access 90% |
| Browser E2E | `npm run test:e2e` (host and in Docker) | 8 passed, 0 failed; repeated 3 times without flakes |
| Production build | `docker build --target runtime` | image 350 MB, user `node`, health check included |
| Dependency audit | `npm audit` | 0 vulnerabilities |
| License audit | `npm run licenses` | 121 production packages: MIT 94, Apache-2.0 8, ISC 7, BlueOak-1.0.0 6, BSD-3-Clause 4, MIT-0 1, MIT OR CC0-1.0 1; none flagged |
| SBOM | `npm run sbom` | `dist/sbom.cdx.json` (CycloneDX) |
| Image scan | `trivy image --severity HIGH,CRITICAL absolute-desk:0.1.0` | 0 findings (after OS upgrade and npm removal; before: 24 in busybox, OpenSSL and npm's bundled tar) |
| Load | `tests/support/load-test.mjs`, 25 concurrent clients, 20 s, 10,035 tickets | 3,584 requests, 0 errors, p50 144 ms, p95 201 ms, p99 237 ms (development server, 2 vCPU) |

## Requirement to test traceability

| Requirement (spec section) | Evidence |
|---|---|
| Tenant login, wrong tenant, guests, expired, bad nonce, wrong audience, bad signature, replayed state, open redirect (5, 18) | `tests/integration/auth.test.ts` |
| Bootstrap admin only by object ID; role changes audited; last admin protected (5) | `auth.test.ts` |
| Inactive users blocked, sessions revoked on deactivation; logout (5) | `auth.test.ts` |
| CSRF token and Origin enforcement (14) | `auth.test.ts` |
| Append-only audit log (12) | `auth.test.ts`; production stack check: runtime role `UPDATE audit_logs` denied |
| Full incident lifecycle with timeline, audit and SLA (6, 18) | `tickets.test.ts`, `e2e/workflows.spec.ts` |
| Unique numbers under concurrency; single-winner claims; stale version rejection (6, 18) | `tickets.test.ts` |
| Reasons for hold, cancel, reject, priority override; transition matrix (6) | `tickets.test.ts` |
| Reopen window and linked follow-up (6) | `tickets.test.ts` |
| Transfer clears incompatible assignee (6) | `tickets.test.ts` |
| On-behalf creation restricted to staff (4) | `tickets.test.ts` |
| Cross-user and cross-team IDOR, internal notes, attachments, search, exports (4, 9, 18) | `tickets.test.ts` (authorization) |
| Managers see direct reports but not restricted tickets or internal notes (4) | `tickets.test.ts` |
| Admin endpoints forbidden to other roles (4) | `tickets.test.ts`, `e2e` |
| Reports and dashboards scoped (11) | `tickets.test.ts`, `self-service-admin.test.ts` |
| Approval routing, premature fulfilment blocked, self-approval blocked (admin included), duplicate decision, missing manager queue, reassignment, rejection reason, invalidation on material change (7) | `tickets.test.ts` (approvals), `e2e` |
| SLA business time: weekends, holidays, boundaries, DST, 24x7 (8) | `tests/unit/business-time.test.ts` |
| SLA pause and resume, response breach while paused, breach dedup, lead escalation, stop and reopen retention, warning threshold, priority recalculation (8) | `operations.test.ts`, `tickets.test.ts` |
| Auto-close, approval reminders, SMTP failure keeps ticket change, retries, no resend, manual retry, housekeeping (9, 16) | `operations.test.ts` |
| Attachment content validation, path names, executable and HTML rejection, authorized download, internal attachments (9) | `tickets.test.ts`, `tests/unit/misc.test.ts` |
| CSV formula injection (11) | `tickets.test.ts`, `misc.test.ts` |
| KB draft visibility, revisions, search (10) | `self-service-admin.test.ts` |
| Asset association and serial restriction (10) | `self-service-admin.test.ts` |
| Feedback ownership (10) | `tickets.test.ts` |
| Configuration validation and audit (12) | `self-service-admin.test.ts` |
| Branding: publish, rollback, reset, export, import, draft privacy, malicious SVG and spoofed images, unauthorized change, persistence across restart, no secrets in public branding (12.1) | `self-service-admin.test.ts`, `e2e` (runtime rebrand visible before sign-in, rollback) |
| Same image, two brands, isolated environments (12.1) | Production Compose kit, stacks `brand-a` and `brand-b`; `docs/evidence/brand-*-signin.png`; no console errors under the production CSP |
| Fresh Compose start, health checks, restart persistence (15, 18) | Production stack: all services healthy; branding unchanged after `restart app worker` |
| Backup and isolated restore (15) | `backup-once.sh` on stack A; restored into new stack C: marker department row and attachment file present; app ready |
| Security headers, HTTPS redirect, database not published, non-root, least-privilege DB role (14, 15) | Production stack checks: CSP with Trusted Types, HSTS, 301 to HTTPS, no published DB port, uid 1000, runtime role cannot DDL or alter audit |
| No test login in production (5) | Test provider lives under `tests/`; `OIDC_ALLOW_INSECURE_ISSUER` and public API docs are refused in production (`misc.test.ts`) |
| Keyboard and accessibility smoke checks (11) | `e2e/workflows.spec.ts` |
| Performance p95 <= 500 ms at 25 users, 10k tickets (16) | Load result above |

## Not verified (external or out of scope for this environment)

- Sign-in against a real Microsoft Entra ID tenant (requires credentials).
- Email delivery through organizational SMTP.
- Firefox and Safari.
- Manual assistive-technology accessibility audit.

## Security review summary

No unresolved critical or high findings in code review, dependency audit or image scan. Residual risks are documented in IMPLEMENTATION_STATUS.md (no malware scanning, Entra disablement detected at next sign-in or session expiry).
