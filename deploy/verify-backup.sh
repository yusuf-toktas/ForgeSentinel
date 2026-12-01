#!/usr/bin/env bash
# Non-destructive restore test: restores a dump into a temporary database, checks a few tables,
# then drops the temporary database. The live database is never touched.
#
# Usage: ./verify-backup.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp>.dump
set -euo pipefail

dump="${1:?usage: verify-backup.sh <file.dump>}"
[[ -r "$dump" ]] || { echo "Cannot read $dump" >&2; exit 1; }
cd "${COMPOSE_DIR:-/srv/compose/forgesentinel}"

check_db="forgesentinel_restore_check"
psql() { docker compose exec -T db psql -U forge -v ON_ERROR_STOP=1 "$@"; }
cleanup() { psql -d postgres -qc "DROP DATABASE IF EXISTS $check_db WITH (FORCE);" >/dev/null || true; }
trap cleanup EXIT

cleanup
psql -d postgres -qc "CREATE DATABASE $check_db OWNER forge;"
docker compose exec -T db pg_restore -U forge -d "$check_db" --no-owner --exit-on-error <"$dump"

echo "Restored into $check_db. Row counts:"
psql -d "$check_db" -At -F ' ' -c "
  select 'module_configs', count(*) from module_configs union all
  select 'mod_cases', count(*) from mod_cases union all
  select 'tickets', count(*) from tickets union all
  select 'backups', count(*) from backups union all
  select 'audit_logs', count(*) from audit_logs union all
  select 'migrations', count(*) from drizzle.__drizzle_migrations;"
echo "Restore test passed. The temporary database is dropped now."
