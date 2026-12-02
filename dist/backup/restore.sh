#!/bin/sh
# Restores a backup into the CURRENT stack. Run only against a stopped, disposable or replacement stack:
#   docker compose stop app worker
#   docker compose run --rm -e RESTORE_DIR=/backups/<stamp> --entrypoint /bin/sh backup /backup/restore.sh
# The database must be empty (fresh volume) unless FORCE=1 is set. Nothing is restored automatically.
set -eu
: "${RESTORE_DIR:?set RESTORE_DIR to a backup directory}"
printf 'db:5432:absolute_desk:absolute_desk_owner:%s\n' "$(cat /run/secrets/db_password)" > /tmp/.pgpass
chmod 600 /tmp/.pgpass
export PGPASSFILE=/tmp/.pgpass
( cd "$RESTORE_DIR" && sha256sum -c SHA256SUMS )
tables=$(psql -tAc "select count(*) from information_schema.tables where table_schema='public' and table_name='tickets'")
if [ "$tables" != "0" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "Refusing to restore over an existing database. Use a fresh volume or set FORCE=1." >&2
  exit 1
fi
pg_restore --no-owner --role=absolute_desk_owner --clean --if-exists --dbname=absolute_desk "$RESTORE_DIR/database.dump"
psql -c "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO absolute_desk_app; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO absolute_desk_app; REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM absolute_desk_app;" || true
echo "Database restored. Restore files with: docker compose run --rm -v <backups>:/backups -v absolute-desk_app-data:/data alpine tar -C /data -xzf $RESTORE_DIR/files.tar.gz"
