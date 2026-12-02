# Deployment guide

Absolute Desk runs on a Linux host with Docker Engine and the Docker Compose plugin. No Node.js or PostgreSQL installation is needed on the host. Single-host deployment does not provide high availability.

## 1. Prerequisites

| Item | Notes |
|---|---|
| Linux host | Debian recommended; 2 vCPU and 4 GB RAM for about 25 concurrent users (measured, see RELEASE_READINESS.md) |
| Docker Engine and Compose plugin | Docker Desktop is not required |
| DNS name | for example `desk.example.com` pointing at the host |
| TLS certificate | from your organizational CA, as `fullchain.pem` and `privkey.pem` |
| Outbound HTTPS | to `login.microsoftonline.com` (sign-in, keys) |
| Outbound SMTP | to your mail relay, if email is enabled |

## 2. Build the image

```sh
docker build --target runtime -t absolute-desk:0.1.0 .
```

Behind a TLS-inspecting proxy, pass its CA as a build secret (never stored in the image):
`docker build --secret id=extra_ca,src=/path/ca.pem --target runtime -t absolute-desk:0.1.0 .`

Copy the image to the target host with `docker save` and `docker load`, or push it to your internal registry. Set `ABSOLUTE_DESK_IMAGE` in `.env` accordingly.

## 3. Register the application in Microsoft Entra ID

1. Entra admin center, App registrations, New registration.
2. Name: your application name. Supported account types: **Accounts in this organizational directory only (single tenant)**.
3. Redirect URI, platform **Web**: `https://desk.example.com/auth/callback` (exactly; no wildcards).
4. Front-channel logout and post-logout redirect: add `https://desk.example.com/signed-out` under Authentication (post logout redirect URIs).
5. Certificates and secrets: create a client secret. Store its value in `dist/secrets/oidc_client_secret`. Record the expiry and rotate before it expires.
6. Token configuration: add the optional ID token claims `email` and `acct` (account type; used to deny guests).
7. API permissions: `openid`, `profile`, `email` (delegated). No admin consent for other APIs is needed. Microsoft Graph is not used in this release.
8. Enterprise applications, your app, Properties: set **Assignment required** to Yes, then assign the users or groups who may sign in. This is the authoritative eligibility control.
9. Note the Directory (tenant) ID and Application (client) ID for `.env`.

Conditional Access and MFA policies apply automatically because sign-in happens at Entra ID. The Entra sign-in page is branded separately in Entra (Company branding).

## 4. Configure

```sh
cd dist
./scripts/init-secrets.sh          # creates database passwords and connection URLs in ./secrets
cp .env.example .env               # then edit
```

Required `.env` values:

| Variable | Example | Meaning |
|---|---|---|
| `ABSOLUTE_DESK_PUBLIC_BASE_URL` | `https://desk.example.com` | Must be https in production; must match the redirect URI host |
| `ABSOLUTE_DESK_OIDC_TENANT_ID` | GUID | Directory (tenant) ID; single tenant only |
| `ABSOLUTE_DESK_OIDC_CLIENT_ID` | GUID | Application (client) ID |
| `ABSOLUTE_DESK_BOOTSTRAP_ADMIN_OBJECT_IDS` | GUID list | Entra object ID(s) of the first administrator(s) |
| `ABSOLUTE_DESK_TICKET_PREFIX` | `IT` | Ticket number prefix (`IT-2026-00001`) |
| `ABSOLUTE_DESK_TRUSTED_PROXIES` | `172.16.0.0/12` | Network of the reverse proxy; forwarded client IPs are trusted only from here |

Secrets live only in `dist/secrets/` (mounted as Docker secrets): `db_password`, `db_app_password`, `database_url`, `migration_database_url`, `oidc_client_secret`, `smtp_password`. Never commit them. Restrict the directory to the deployment operators.

Optional: initial branding. Copy a brand file (see `dist/branding/`) and set `ABSOLUTE_DESK_BRANDING_FILE=/config/branding/<file>.json`. It is used only until branding is first published in the administration UI.

## 5. Email (SMTP)

Set `ABSOLUTE_DESK_EMAIL_ENABLED=true`, `SMTP_HOST`, `SMTP_PORT` (587 with STARTTLS or 465 with `SMTP_SECURE=true`), `SMTP_USER`, `SMTP_FROM`, and the password in `secrets/smtp_password`. `SMTP_REQUIRE_TLS=true` is the production default. The sender address must be authorized by your mail system (SPF, DKIM, relay permissions). With email disabled, in-app notifications still work and email intents are marked as skipped.

## 6. TLS

Place `fullchain.pem` and `privkey.pem` in `dist/nginx/certs/`. NGINX listens on 443 (TLS 1.2 and 1.3) and redirects 80 to 443. If an existing approved reverse proxy terminates TLS, remove the `proxy` service, expose `app:3000` to that proxy only, and set `ABSOLUTE_DESK_TRUSTED_PROXIES` to its address.

## 7. Start

```sh
docker compose up -d
docker compose ps        # app should become healthy within a minute
```

On first start the database volume is initialized with the owner and least-privilege runtime roles, the application applies migrations (under an advisory lock), seeds configuration (teams, categories, services, SLA defaults, templates) and publishes the initial branding. No users or tickets are seeded.

Sign in with a bootstrap administrator account. Then, in Administration:

1. Users and roles: assign Agent and Manager roles; set reporting managers (approvals route to them).
2. Support teams: add agents to teams; mark leads.
3. Configuration: review categories, services, approval settings, SLA targets and business calendar, holidays.
4. Branding and appearance: set names, logos and colors; preview; publish.

## 8. Administrator recovery

If no administrator can sign in, add an existing user's Entra object ID to `ABSOLUTE_DESK_BOOTSTRAP_ADMIN_OBJECT_IDS`, run `docker compose up -d app`, and sign in as that user. The grant is audited (`role.bootstrap_grant`). Remove the variable afterwards if desired; granted roles persist.

## 9. Verification checklist (environment specific)

- [ ] Sign-in with an assigned user succeeds; an unassigned user and a guest are refused.
- [ ] Sign-out returns to `/signed-out` through Entra.
- [ ] The bootstrap administrator sees Administration.
- [ ] A test email arrives (create a ticket; check System health, Email).
- [ ] Backup service writes a backup (see operations guide) and a restore test succeeds on a separate host.
