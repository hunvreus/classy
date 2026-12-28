#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

env_value() {
  local name="$1"
  [[ -f .env ]] || return 0

  awk -v key="$name" '
    /^[[:space:]]*($|#)/ { next }
    index($0, "=") == 0 { next }
    {
      raw_key = substr($0, 1, index($0, "=") - 1)
      value = substr($0, index($0, "=") + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", raw_key)
      if (raw_key != key) { next }
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      if ((substr(value, 1, 1) == "\"" && substr(value, length(value), 1) == "\"") ||
          (substr(value, 1, 1) == "'"'"'" && substr(value, length(value), 1) == "'"'"'")) {
        value = substr(value, 2, length(value) - 2)
      }
      print value
      exit
    }
  ' .env
}

BACKUP_DIR="${BACKUP_DIR:-$(env_value BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-/opt/classy/backups}"
BACKUP_SYNC_COMMAND="${BACKUP_SYNC_COMMAND:-$(env_value BACKUP_SYNC_COMMAND)}"
BACKUP_RSYNC_TARGET="${BACKUP_RSYNC_TARGET:-$(env_value BACKUP_RSYNC_TARGET)}"
S3_BACKUP_BUCKET="${S3_BACKUP_BUCKET:-$(env_value S3_BACKUP_BUCKET)}"

if [[ ! -d "$BACKUP_DIR" ]]; then
  echo "Backup directory does not exist: $BACKUP_DIR" >&2
  exit 1
fi

if [[ -n "$BACKUP_SYNC_COMMAND" ]]; then
  export BACKUP_DIR
  sh -lc "$BACKUP_SYNC_COMMAND"
  exit 0
fi

if [[ -n "$S3_BACKUP_BUCKET" ]]; then
  export BACKUP_DIR S3_BACKUP_BUCKET
  ./sync-backups-r2.sh
  exit 0
fi

if [[ -n "$BACKUP_RSYNC_TARGET" ]]; then
  if ! command -v rsync >/dev/null 2>&1; then
    echo "rsync is not installed." >&2
    exit 1
  fi

  rsync -az --protect-args "${BACKUP_DIR%/}/" "$BACKUP_RSYNC_TARGET"
  exit 0
fi

echo "Set BACKUP_SYNC_COMMAND or BACKUP_RSYNC_TARGET to sync backups off-server." >&2
exit 1
