# Absolute Desk deployment kit

Everything needed to run Absolute Desk in production with Docker Engine and Docker Compose. The full guide is `docs/deployment.md` in the repository; operations (backup, restore, upgrade) are in `docs/operations.md`.

## Contents

| Path | Purpose |
|---|---|
| `compose.yaml` | Services: proxy (NGINX), app, worker, db (PostgreSQL), backup |
| `.env.example` | Non-secret settings; copy to `.env` |
| `scripts/init-secrets.sh` | Generates database credentials and connection URLs in `secrets/` |
| `db-init/` | Creates the least-privilege runtime database role on first start |
| `nginx/nginx.conf`, `nginx/certs/` | TLS reverse proxy; place your certificate files in `certs/` |
| `backup/` | Daily backup loop, one-shot backup, restore script |
| `branding/` | Sample brand files for initial branding |
| `sbom.cdx.json`, `THIRD_PARTY_NOTICES.md` | Software bill of materials and third-party licenses |

## Steps

1. Load or build the image `absolute-desk:0.1.0` on the host (`docker build --target runtime -t absolute-desk:0.1.0 .` in the repository).
2. `./scripts/init-secrets.sh`
3. Write the Entra client secret to `secrets/oidc_client_secret` (and the SMTP password to `secrets/smtp_password` if email is used).
4. `cp .env.example .env` and set the public URL, tenant ID, client ID, bootstrap administrator object ID and SMTP settings.
5. Put `fullchain.pem` and `privkey.pem` in `nginx/certs/`.
6. `docker compose up -d`, then `docker compose ps` until `app` is healthy.
7. Sign in as the bootstrap administrator and complete the setup in Administration.

Keep `secrets/` and `backups/` private and copy backups off the host daily.
