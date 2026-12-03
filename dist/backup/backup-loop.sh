#!/bin/sh
# Daily backup loop: a consistent PostgreSQL dump plus an attachment archive, then retention.
set -eu
printf 'db:5432:absolute_desk:absolute_desk_owner:%s\n' "$(cat /run/secrets/db_password)" > /tmp/.pgpass
chmod 600 /tmp/.pgpass
while true; do
  now_h=$(date -u +%H)
  if [ "$now_h" = "$(printf '%02d' "$BACKUP_HOUR_UTC")" ] || [ "${RUN_NOW:-}" = "1" ]; then
    sh /backup/backup-once.sh
    RUN_NOW=0
    sleep 3700
  fi
  sleep 300
done
