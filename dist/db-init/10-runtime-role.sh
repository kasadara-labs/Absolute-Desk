#!/bin/sh
# Runs once when the database volume is first initialized (official postgres image entrypoint).
# Creates the least-privilege runtime role used by the application and worker.
set -eu
APP_PASSWORD="$(cat /run/secrets/db_app_password)"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v app_password="$APP_PASSWORD" <<'SQL'
CREATE ROLE absolute_desk_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT CONNECT ON DATABASE absolute_desk TO absolute_desk_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
