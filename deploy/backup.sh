#!/usr/bin/env bash
# Forge Sentinel database backup for Restic.
#
# Writes a consistent pg_dump archive (custom format), checks that it can be read back, keeps the
# newest $KEEP archives and records the result in backup-status.json (shown on the dashboard's
# System health and Backup pages). Your existing Restic job should include $BACKUP_DIR and
# $APPDATA_DIR. If RESTIC_REPOSITORY (and its password variables) are set, this script also runs
# `restic backup` itself.
#
# Do not back up /srv/databases/forgesentinel with Restic while PostgreSQL runs: copying live
# database files does not give a usable backup. The dump is the database backup.
#
# Usage (as root or a member of the docker group):  ./backup.sh
# Schedule: see deploy/systemd/forgesentinel-backup.{service,timer}
set -euo pipefail

COMPOSE_DIR="${COMPOSE_DIR:-/srv/compose/forgesentinel}"
BACKUP_DIR="${BACKUP_DIR:-/DATA/AppData/ForgeSentinel/backups}"
APPDATA_DIR="${APPDATA_DIR:-/srv/appdata/forgesentinel}"
KEEP="${KEEP:-14}"

status_file="$BACKUP_DIR/backup-status.json"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$BACKUP_DIR/forgesentinel-$stamp.dump"
partial="$file.partial"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
restic_result="skipped"

write_status() {
  local ok="$1" message="$2" size=0
  [[ -f "$file" ]] && size="$(stat -c %s "$file")"
  printf '{"ok":%s,"startedAt":"%s","finishedAt":"%s","file":"%s","sizeBytes":%s,"restic":"%s","message":"%s"}\n' \
    "$ok" "$started" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$file")" "$size" "$restic_result" "$message" >"$status_file.tmp"
  chmod 644 "$status_file.tmp"
  mv -f "$status_file.tmp" "$status_file"
}

on_error() {
  local line="$1"
  rm -f "$partial"
  write_status false "backup failed at line $line"
  echo "Backup FAILED (line $line)" >&2
}
trap 'on_error $LINENO' ERR

install -d -m 755 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# 1. Dump (consistent snapshot; the app keeps running).
docker compose exec -T db pg_dump -U forge -d forgesentinel --format=custom --compress=6 >"$partial"
# 2. Verify the archive can be read before it replaces anything.
docker compose exec -T db pg_restore --list <"$partial" >/dev/null
chmod 640 "$partial"
mv -f "$partial" "$file"
# 3. Retention: keep the newest $KEEP archives.
find "$BACKUP_DIR" -maxdepth 1 -name 'forgesentinel-*.dump' -printf '%T@ %p\n' | sort -rn | tail -n +"$((KEEP + 1))" | cut -d' ' -f2- | xargs -r rm -f --

# 4. Optional: hand over to Restic directly.
if [[ -n "${RESTIC_REPOSITORY:-}" ]]; then
  if restic backup --tag forgesentinel --host "$(hostname)" "$BACKUP_DIR" "$APPDATA_DIR"; then
    restic_result="ok"
  else
    restic_result="failed"
  fi
fi

trap - ERR
if [[ "$restic_result" == "failed" ]]; then
  write_status false "dump verified, restic backup failed"
  exit 1
fi
write_status true "dump verified"
echo "Backup written: $file"
