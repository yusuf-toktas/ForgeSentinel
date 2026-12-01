#!/usr/bin/env bash
# Update Forge Sentinel to a git tag or commit, with a backup first and automatic health check.
#
#   ./update.sh v1.1.0
#
# Steps: backup → checkout → build image forgesentinel:<ref> → start it → wait until healthy.
# If the new version does not become healthy, the previous image is started again. Database
# migrations only move forward: if the new version already migrated the database, roll back by
# restoring the backup taken in step 1 (see docs/self-hosting.md → Rollback).
set -euo pipefail

ref="${1:?usage: update.sh <git tag or commit>}"
here="$(cd "$(dirname "$0")" && pwd)"
cd "${COMPOSE_DIR:-/srv/compose/forgesentinel}"
src="${FORGE_SOURCE:-./src}"

current_image="$(grep -E '^FORGE_IMAGE=' .env | cut -d= -f2- || true)"
current_image="${current_image:-forgesentinel:local}"
new_image="forgesentinel:${ref//\//-}"

set_image() {
  if grep -qE '^FORGE_IMAGE=' .env; then sed -i "s|^FORGE_IMAGE=.*|FORGE_IMAGE=$1|" .env; else echo "FORGE_IMAGE=$1" >>.env; fi
}

wait_healthy() {
  local id status
  for _ in $(seq 1 36); do
    id="$(docker compose ps -q app)"
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" 2>/dev/null || true)"
    [[ "$status" == "healthy" ]] && return 0
    sleep 5
  done
  return 1
}

echo "1/5 Backup before updating"
"$here/backup.sh"

echo "2/5 Checking out $ref"
git -C "$src" fetch --tags --quiet
git -C "$src" checkout --quiet --detach "$ref"

echo "3/5 Building $new_image"
FORGE_IMAGE="$new_image" docker compose build app

echo "4/5 Starting $new_image (previous: $current_image)"
set_image "$new_image"
docker compose up -d app

echo "5/5 Waiting for the health check"
if wait_healthy; then
  echo "Updated to $ref. Previous image $current_image is kept for rollback."
  exit 0
fi

echo "The new version did not become healthy. Starting $current_image again." >&2
docker compose logs --tail 80 app >&2 || true
set_image "$current_image"
docker compose up -d app
wait_healthy && echo "Rolled back to $current_image." >&2
echo "If the database was migrated by the failed version, restore the backup from step 1 (restore.sh)." >&2
exit 1
