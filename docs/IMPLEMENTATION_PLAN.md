# Implementation plan

Source requirement: IT-HelpDesk-Implementation.md (project knowledge). Brand: AbsoluteDesk.md. UI rules: modern_web_application_ui_ux_guidelines.md.

Work is delivered in vertical slices, each implemented, tested and corrected before the next. Security, authorization, migrations, audit and tests run through every phase.

| Phase | Scope | Status |
|---|---|---|
| 1. Foundation | Repository layout, pinned dependencies, typed configuration, SQL migrations and migrator, Docker build, OIDC sign-in with PKCE, sessions, CSRF, RBAC and ticket visibility, bootstrap administrator, audit trail, branding schema and runtime theming, application shell | Done |
| 2. Core HelpDesk | Users and hierarchy, teams, categories, ticket lifecycle and transition matrix, priority matrix, assignment and claims, comments and internal notes, attachments, timeline, search and filters, role dashboards | Done |
| 3. Operational workflows | Service catalog, approvals with routing and administrator queue, business calendars and SLA engine, durable jobs, in-app and email notifications with outbox, escalation, auto-close, reopen and follow-up | Done |
| 4. Self-service and reporting | Knowledge base with revisions, asset references, feedback, reports and CSV export, remaining administration, branding administration with preview, publish, rollback, reset, import and export | Done |
| 5. Hardening and release | Security review items, concurrency tests, load test, accessibility smoke tests, license audit and SBOM, image scan and hardening, fresh deployment, two-brand verification, backup and isolated restore, documentation | Done, with external verification items open (see IMPLEMENTATION_STATUS.md) |

## Verification approach

- Unit tests for pure rules (business time, priority, CSV, file names, configuration, branding validation).
- Integration tests against real PostgreSQL through the HTTP API with a test OIDC provider: authentication, every role's allowed and forbidden operations, workflow, approvals, SLA, jobs, notifications, attachments, exports, knowledge base, assets, reports, administration and branding.
- Browser tests (Playwright) for employee, agent, manager and administrator journeys, keyboard paths and accessibility smoke checks, run both on a host and fully inside Docker.
- Deployment tests with the production Compose kit: two brands from one image, security headers, database privileges, restart persistence, backup and restore.
