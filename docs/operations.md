# Operations guide

All commands run in `dist/` with Docker Compose. Project name defaults to `absolute-desk`.

## Services

| Service | Purpose | Health |
|---|---|---|
| `proxy` | NGINX, TLS termination | port 443 |
| `app` | API and web client; runs migrations on start | `/health/ready` (database reachable and migrated), `/health/live` |
| `worker` | Scheduled jobs | Administration, System health, Background jobs |
| `db` | PostgreSQL 18 | `pg_isready` |
| `backup` | Daily database dump and file archive | logs |

`/health/live` and `/health/ready` disclose no internal details. The administrator page System health shows version, database latency and size, migrations, job runs, email outbox counts and failed emails (with retry).

## Logs

Structured JSON (Pino) on stdout, rotated by Docker (`max-size 20m`, 5 files). Each response carries `x-correlation-id`, which also appears in error responses, logs and audit entries.

```sh
docker compose logs -f app worker
```

Cookies, authorization headers, CSRF tokens and fields named like secrets or passwords are redacted. Request bodies are not logged.

## Scheduled jobs

| Job | Schedule (UTC) | Effect |
|---|---|---|
| sla-scan | every minute | marks warnings and breaches once, notifies assignee, team, leads |
| outbox-dispatch | every minute | sends pending emails; retries with backoff up to 8 attempts |
| approval-reminders | every 15 min | reminds overdue approvers once per configured interval |
| auto-close | every 15 min | closes resolved tickets after the configured days |
| housekeeping | hourly | removes expired sessions, stale sign-in transactions, old read notifications and sent emails |
| attachment-cleanup | daily 03:43 | deletes stored files without a database record (older than 24 h) |

Jobs are durable (pg-boss tables in PostgreSQL), singleton per job name and idempotent; restarts are safe. Email delivery is at-least-once: after a crash between the SMTP server accepting a message and the row being marked sent, one duplicate can be sent.

## Backups

The `backup` service runs daily at `BACKUP_HOUR_UTC` (default 20 UTC, 01:30 IST) and writes to `BACKUP_DIR` (default `dist/backups`):

```
backups/<timestamp>/database.dump   pg_dump custom format
backups/<timestamp>/files.tar.gz     attachments and brand images
backups/<timestamp>/SHA256SUMS
```

The dump is taken before the file archive; uploaded files are never modified, so every file referenced by the dump is in the archive. Older backups are deleted after `BACKUP_RETENTION_DAYS` (default 14). Each run verifies the dump is readable (`pg_restore --list`).

Run a backup now:

```sh
docker compose exec -e RUN_NOW=1 backup sh -c 'printf "db:5432:absolute_desk:absolute_desk_owner:%s\n" "$(cat /run/secrets/db_password)" > /tmp/.pgpass; chmod 600 /tmp/.pgpass; sh /backup/backup-once.sh'
```

Off-host copies: copy `BACKUP_DIR` to protected storage outside the host every day (for example `rsync` or your backup agent), encrypt at rest, and keep a retention period agreed with your organization (it may differ from the on-host retention). Backups contain personal data and ticket content.

## Restore (never over production automatically)

Restore into a fresh, isolated stack (separate host or separate Compose project with new volumes):

```sh
# on the restore target, with the same image and its own secrets
docker compose up -d db
docker compose run --rm -e RESTORE_DIR=/backups/<timestamp> -e FORCE=1 --entrypoint /bin/sh backup /backup/restore.sh
docker run --rm -v <project>_app-data:/data -v "$PWD/backups:/backups:ro" postgres:18.7-alpine \
  tar -C /data -xzf /backups/<timestamp>/files.tar.gz
docker compose up -d
```

The script verifies checksums, refuses to overwrite a database that already has data unless `FORCE=1`, restores the dump and re-applies runtime role privileges. Warnings about the `pgboss` schema during `--clean` are expected on a fresh database. A restore exercise is recorded in RELEASE_READINESS.md.

## Upgrade

1. Take a backup and copy it off-host.
2. Load the new image and set `ABSOLUTE_DESK_IMAGE` in `.env`.
3. `docker compose up -d app worker`. Migrations run automatically at app start under an advisory lock; applied migrations are checksummed and a modified migration stops startup.
4. Check System health.

Rollback: migrations are forward-only. If a release added a migration, rolling back the image is not supported against the migrated database; restore the pre-upgrade backup into a fresh stack with the previous image. Release notes state whether a release contains migrations.

## Security operations

- Rotate the Entra client secret before expiry: update `secrets/oidc_client_secret`, then `docker compose up -d app`.
- Revoke a user's sessions: Administration, Users, Sign out (also happens automatically on deactivation).
- Audit trail: Administration, Audit logs (filter by action prefix such as `role.`, `auth.`, `ticket.`, `config.`, `branding.`). Audit rows cannot be updated or deleted by any database role.
- Rate limits: 600 requests per minute per client IP for the API and 30 per minute for sign-in by default (`ABSOLUTE_DESK_RATE_LIMIT_PER_MINUTE`, `ABSOLUTE_DESK_AUTH_RATE_LIMIT_PER_MINUTE`). Correct `ABSOLUTE_DESK_TRUSTED_PROXIES` is required so limits apply per user IP, not per proxy.
- Malware scanning of attachments is not built in. If required, scan the `app-data` volume with your endpoint protection or add an ICAP scanner in front of uploads; content-type validation and download sandboxing remain in place either way.
- Dependency and image checks: `npm run licenses` (license audit and THIRD_PARTY_NOTICES), `npm run sbom` (CycloneDX SBOM), and an image scanner such as Trivy: `trivy image absolute-desk:<version>`.

## Retention

Tickets, attachments and audit logs are never deleted automatically. Read in-app notifications are removed after 180 days (configurable), sent or skipped email records after 30 days, expired sessions after one day. Database backups follow the backup retention above.

## Troubleshooting

| Symptom | Check |
|---|---|
| Sign-in redirects to "sign-in service is unavailable" | Outbound HTTPS to login.microsoftonline.com; `ABSOLUTE_DESK_OIDC_TENANT_ID` |
| Sign-in fails with "Only accounts from your organization" | Account belongs to another tenant |
| Sign-in loops or "expired" | Redirect URI and `PUBLIC_BASE_URL` must match exactly; clock skew on the host |
| App unhealthy at start | `docker compose logs app`: configuration errors name the variable, never its value |
| No emails | System health, Email; outbox `last_error`; SMTP firewall and credentials |
| Jobs not running | `docker compose logs worker`; worker waits until migrations exist |
