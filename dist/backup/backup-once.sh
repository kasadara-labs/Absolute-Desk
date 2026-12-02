#!/bin/sh
# One backup run. The database dump is taken first; attachments are archived afterwards, so every
# attachment referenced by the dump exists in the archive (files are never modified after upload).
set -eu
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dir="/backups/$stamp"
mkdir -p "$dir"
pg_dump --format=custom --no-owner --file="$dir/database.dump"
tar -C /data -czf "$dir/files.tar.gz" attachments brand
( cd "$dir" && sha256sum database.dump files.tar.gz > SHA256SUMS )
pg_restore --list "$dir/database.dump" > /dev/null
echo "backup complete: $dir"
find /backups -mindepth 1 -maxdepth 1 -type d -mtime +"${BACKUP_RETENTION_DAYS:-14}" -exec rm -rf {} +
