# Architecture

## Overview

```
Browser --HTTPS--> NGINX (proxy) --HTTP--> app (Fastify: REST API + compiled client)
   |                                          |  \
   +-- OIDC redirects --> Microsoft Entra ID   |   +--> /data volume (attachments, brand images)
                                              v
                                   PostgreSQL (private network)
                                              ^
                       worker (same image) ---+--> organizational SMTP
```

- One container image. `app` serves `/api/v1/*`, `/auth/*`, health endpoints and the static client. `worker` runs scheduled jobs (pg-boss): SLA scan, email outbox, approval reminders, auto-close, housekeeping, orphan file cleanup.
- PostgreSQL is the only stateful service besides the file volume. No Redis, queues or search engines.
- The database is on an internal Docker network and is never published.

## Code structure

| Path | Responsibility |
|---|---|
| `src/server/config.ts` | Typed, validated configuration from `ABSOLUTE_DESK_*` variables and `*_FILE` secrets |
| `src/server/app.ts` | Fastify setup: security headers and CSP, cookies, rate limits, multipart, OpenAPI, authentication hook, CSRF, problem responses, static client |
| `src/server/auth` | OIDC (Entra ID), JIT provisioning, sessions |
| `src/server/lib` | Actor and roles, ticket visibility predicate, business-time engine, audit, settings, CSV |
| `src/server/modules` | Domain services: tickets (workflow), approvals, SLA, notifications and email, files, branding, history |
| `src/server/routes` | HTTP adapters with JSON Schema validation; no business rules |
| `src/server/jobs` | Scheduled job registration and job bodies |
| `src/server/db` | Pool, transactions, migrator, SQL migrations |
| `src/web` | Client: shell, router, Absolute UI wrappers, pages per feature |

## Request lifecycle

1. `onRequest`: correlation ID; session cookie lookup (hash), idle and absolute expiry; actor load (roles, active status, team memberships). Unsafe methods require a matching `X-CSRF-Token` and same-origin `Origin`.
2. `preHandler`: every `/api/v1` route requires an authenticated actor unless marked public (`/api/v1/me`, `/api/v1/branding`, brand assets, logout).
3. Handler: JSON Schema validated input; domain function inside a transaction; record-level checks; audit and history written in the same transaction.
4. Errors: `application/problem+json` with a stable `code`, field `errors` and the correlation ID; no stack traces.

## Authorization model

Roles: Employee (everyone), Manager, Agent, Administrator. Team membership only matters together with the Agent role.

A ticket is visible to: requester, beneficiary, assignee, Agents in the owning team, any approver of the ticket, Managers of the requester or beneficiary (unless the ticket is restricted), Administrators. The same SQL predicate (`ticketVisibilitySql`) scopes detail reads, lists, search, exports, attachments, dashboards and reports. "Can work" (assign, transition, internal notes) means Administrator, or Agent in the owning team or assigned.

## Ticket workflow

| From | Action | To | Who | Requirements |
|---|---|---|---|---|
| (new) | create | Open or Pending approval | anyone | approval required by service or category |
| Pending approval | approve / reject | Open / Rejected | assigned approver (not requester or beneficiary) | reject needs a reason |
| Open, Reopened | assign or claim | Assigned | staff in scope | assignee must be an active agent of the team |
| Assigned, Reopened, Open | start | In progress | staff in scope | assigns the actor if unassigned |
| Assigned, In progress | hold / await_employee | On hold / Awaiting employee | staff in scope | reason |
| On hold, Awaiting employee | resume | In progress | staff in scope; an employee reply also resumes from Awaiting employee | |
| Assigned, In progress, On hold, Awaiting employee, Reopened | resolve | Resolved | staff in scope | resolution summary |
| Resolved | accept | Closed | requester or beneficiary | |
| Resolved | reopen | Reopened | participant or staff | reason |
| Closed | reopen | Reopened | participant, within the reopen window (default 7 days) | reason; after the window: follow-up ticket |
| any non-terminal except Resolved | cancel | Cancelled | participant or staff | reason |
| Resolved | auto-close | Closed | system | after N days (default 5) |

Transfers clear an assignee who is not in the new team (status returns to Open). Approval-gated tickets cannot be worked or resolved until approved. Database CHECK constraints also reject impossible combinations (for example Assigned without an assignee, Resolved without a summary).

## SLA engine

`src/server/lib/business-time.ts` computes working minutes in an IANA time zone with working days, hours and holidays, handling DST. `src/server/modules/sla.ts` keeps one row per ticket: targets, due and warning instants, consumed resolution minutes, running state, breach timestamps, and pause segments. See D-18 in DECISIONS.md for the rules.

## Data model

| Table | Purpose |
|---|---|
| `users`, `roles`, `user_roles`, `departments`, `locations` | Identity (tenant ID + object ID), profile, hierarchy, roles |
| `sessions`, `login_transactions` | Server-side sessions; single-use OIDC state, nonce and PKCE verifier |
| `support_teams`, `support_team_members` | Teams, members, leads, default triage team |
| `ticket_types`, `ticket_categories` | Types; two-level categories with routing team and approval settings |
| `service_catalog` | Requestable services with defaults, approval and SLA settings |
| `business_calendars`, `holidays`, `sla_policies` | Working time and SLA targets per priority (versioned) |
| `tickets`, `ticket_sequences` | Tickets with full-text search vector and version; atomic numbering |
| `ticket_comments`, `ticket_attachments`, `ticket_history` | Conversation (public and internal), files, timeline |
| `ticket_approvals` | Approval cycles; one open approval per ticket enforced by a partial unique index |
| `ticket_sla`, `ticket_sla_segments` | SLA state and pause or stop segments |
| `ticket_feedback` | One rating per ticket |
| `assets` | Basic asset references |
| `knowledge_articles`, `knowledge_article_revisions` | Articles with search vector, status and revision history |
| `notifications`, `notification_outbox`, `notification_templates` | In-app notifications, email intents, templates |
| `audit_logs` | Append-only audit trail (trigger-protected) |
| `system_settings` | Workflow, priority matrix, attachments, display, retention |
| `branding_versions`, `brand_assets` | Versioned branding (draft, published, archived) and images |
| `schema_migrations` | Applied migrations with checksums |
| schema `pgboss` | Job queue tables owned by pg-boss |

All timestamps are `timestamptz` (UTC). Foreign keys, unique and check constraints are declared in `src/server/db/migrations/0001_init.sql`.

## API

REST under `/api/v1`, JSON bodies validated by JSON Schema (TypeBox), pagination envelope `{ items, total, page, pageSize }` (page size at most 100), problem responses per RFC 9457. OpenAPI is generated from route schemas and served at `/api/docs` (administrators only in production; disabled with `ABSOLUTE_DESK_API_DOCS=off`).

## Client

Framework-free TypeScript using Absolute UI components (sidebar, data table, forms, dialogs, toasts, charts, tabs, stat cards). Text is always inserted with `textContent`; the page runs under `script-src 'self'`, `style-src 'self'` and `require-trusted-types-for 'script'`. Theme and density come from the published brand; users choose light, dark or system.
