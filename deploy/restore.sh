#!/usr/bin/env bash
# DESTRUCTIVE: replaces the whole Forge Sentinel database with a pg_dump archive.
# A safety dump of the current database is taken first. Test the archive with
# verify-backup.sh before using this on a live server.
#
# Usage: ./restore.sh /DATA/AppData/ForgeSentinel/backups/forgesentinel-<stamp>.dump --yes
set -euo pipefail

dump="${1:?usage: restore.sh <file.dump> --yes}"
[[ -r "$dump" ]] || { echo "Cannot read $dump" >&2; exit 1; }
if [[ "${2:-}" != "--yes" ]]; then
  echo "This replaces ALL Forge Sentinel data with the contents of:"
  echo "  $dump"
  echo "A safety backup of the current database is taken first. Re-run with --yes to continue."
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
cd "${COMPOSE_DIR:-/srv/compose/forgesentinel}"

echo "1/4 Safety backup of the current database"
"$here/backup.sh"

echo "2/4 Stopping the app"
docker compose stop app

echo "3/4 Restoring $dump"
docker compose exec -T db psql -U forge -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS forgesentinel WITH (FORCE);" \
  -c "CREATE DATABASE forgesentinel OWNER forge;"
docker compose exec -T db pg_restore -U forge -d forgesentinel --no-owner --exit-on-error <"$dump"

echo "4/4 Starting the app (pending migrations run automatically)"
docker compose start app
echo "Done. Check the dashboard's System health page."
