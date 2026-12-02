#!/bin/sh
# Generates database credentials and the matching connection URLs under ./secrets.
# The OIDC client secret and SMTP password must be written by you (see README).
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p secrets
gen() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
[ -f secrets/db_password ] || gen > secrets/db_password
[ -f secrets/db_app_password ] || gen > secrets/db_app_password
printf 'postgres://absolute_desk_app:%s@db:5432/absolute_desk' "$(cat secrets/db_app_password)" > secrets/database_url
printf 'postgres://absolute_desk_owner:%s@db:5432/absolute_desk' "$(cat secrets/db_password)" > secrets/migration_database_url
[ -f secrets/oidc_client_secret ] || : > secrets/oidc_client_secret
[ -f secrets/smtp_password ] || : > secrets/smtp_password
# The containers run as non-root users that must be able to read the mounted secret files.
chmod 644 secrets/*
echo "Secrets written to $(pwd)/secrets. Add the Entra client secret to secrets/oidc_client_secret."
