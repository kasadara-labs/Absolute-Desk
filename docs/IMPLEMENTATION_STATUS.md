# Implementation status

Last updated: 2026-12-03. Branch: `feat/foundation`.

Overall: **code complete and locally verified** for all mandatory features. **Not yet production-deployment ready**: real Entra ID sign-in and real SMTP delivery need verification in the target tenant and mail system (no credentials were available).

## Completed

- Phases 1 to 5 as listed in IMPLEMENTATION_PLAN.md.
- 69 unit and integration tests, 8 browser tests; all passing on the host and inside Docker (`compose.test.yaml`).
- Production image `absolute-desk:0.1.0` (non-root, OS packages upgraded, npm removed): 0 HIGH or CRITICAL findings (Trivy, 2026-12-03).
- Fresh deployment of the production Compose kit, two brands from one image, restart persistence, backup and isolated restore.

## Open items and known gaps

| Item | Type | Notes |
|---|---|---|
| Real Entra ID sign-in | External verification | Needs app registration, tenant ID, client secret. Follow docs/deployment.md section 9. |
| Real SMTP delivery | External verification | Needs relay details and sender authorization. Retry, failure and dedup logic is tested with a failing and a capturing transport. |
| Microsoft Graph directory and manager sync | Not implemented (optional) | Administrators maintain managers, departments and locations. |
| Attachment malware scanning | Not implemented | Documented options in docs/operations.md. Content validation and download sandboxing are in place. |
| Ticket retention purge | Not implemented | Tickets, files and audit logs are never auto-deleted (specification default). |
| @-mention picker in the comment editor | UI gap | API supports `mentions` with access checks; the composer does not yet offer a picker. |
| Knowledge base attachment upload UI | UI gap | API supports uploads and the article page lists files; editor upload control not built. |
| XLSX export | Optional, not built | CSV with formula-injection protection is provided. |
| Browser coverage | Partial | Automated tests run in Chromium only; Firefox and Safari are untested. |
| Formal WCAG 2.2 AA audit | Not done | Automated smoke checks (landmarks, single h1, labelled controls, keyboard skip link) pass; Absolute UI components are WCAG-tested upstream. A manual audit with assistive technology is recommended. |
| Client bundle size | Improvement | Single 580 KB (167 KB gzip) chunk; route-level code splitting would reduce first load. |
| Full browser login against the production-mode stack | Verification gap | Production mode requires an HTTPS issuer, so browser journeys ran against development mode of the same code and image build; production-mode stack checks covered health, branding, headers, privileges, persistence and backup. |
| CI | Manual trigger | `.github/workflows/ci.yml` runs only on manual dispatch until enabled. |

## Next steps

1. Register the Entra application and run the deployment verification checklist.
2. Confirm SLA targets, approval rules and business calendar with the organization.
3. Decide on Graph sync, malware scanning and retention policy.
