#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

source ./deploy-lock.sh
source ./deploy-env.sh
acquire_deploy_lock
umask 077
BACKUP_DIR="${BACKUP_DIR:-$(env_file_value .env BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="${BACKUP_DIR}/classy-data-${TIMESTAMP}.tar.gz"

mkdir -p "$BACKUP_DIR"
volume="${CLASSY_DATA_VOLUME:-$(env_file_value .env CLASSY_DATA_VOLUME)}"
volume="${volume:-classy_classy-data}"
docker volume inspect "$volume" >/dev/null
docker compose ps --status running --services | grep -Fxq app
restart() {
  docker compose start app || echo "Could not restart Classy" >&2
  rm -f "$ARCHIVE.partial"
  release_deploy_lock
}
container="$(docker compose ps -q app)"
mounted="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/.data"}}{{.Name}}{{end}}{{end}}' "$container")"
if [[ "$mounted" != "$volume" ]]; then
  echo "The running data volume differs from CLASSY_DATA_VOLUME. Check the configuration before backing up." >&2
  exit 1
fi
trap restart EXIT
docker compose stop -t 60 app
if [[ "$(docker inspect -f '{{.State.ExitCode}}' "$container")" != 0 ]]; then
  echo "Classy did not shut down cleanly. Check the app logs and retry the backup." >&2
  exit 1
fi
docker run --rm -v "$volume:/data:ro" alpine:3.22 \
  sh -ec 'test -s /data/directory.sqlite && tar -czf - -C /data .' > "$ARCHIVE.partial"
docker compose start app
trap 'rm -f "$ARCHIVE.partial"; release_deploy_lock' EXIT
gzip -t "$ARCHIVE.partial"
mv "$ARCHIVE.partial" "$ARCHIVE"
echo "$ARCHIVE"
