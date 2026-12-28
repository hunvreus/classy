#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -f .env ]]; then
  echo "Missing ops/hetzner/.env." >&2
  exit 1
fi

env_value() {
  local name="$1"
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
S3_BACKUP_BUCKET="${S3_BACKUP_BUCKET:-$(env_value S3_BACKUP_BUCKET)}"
S3_BACKUP_PREFIX="${S3_BACKUP_PREFIX:-$(env_value S3_BACKUP_PREFIX)}"
S3_BACKUP_PREFIX="${S3_BACKUP_PREFIX:-classy}"
S3_BACKUP_ENDPOINT="${S3_BACKUP_ENDPOINT:-$(env_value S3_BACKUP_ENDPOINT)}"
S3_BACKUP_REGION="${S3_BACKUP_REGION:-$(env_value S3_BACKUP_REGION)}"
S3_BACKUP_REGION="${S3_BACKUP_REGION:-auto}"
S3_BACKUP_ACCESS_KEY_ID="${S3_BACKUP_ACCESS_KEY_ID:-$(env_value S3_BACKUP_ACCESS_KEY_ID)}"
S3_BACKUP_SECRET_ACCESS_KEY="${S3_BACKUP_SECRET_ACCESS_KEY:-$(env_value S3_BACKUP_SECRET_ACCESS_KEY)}"

if [[ ! -d "$BACKUP_DIR" ]]; then
  echo "Backup directory does not exist: $BACKUP_DIR" >&2
  exit 1
fi

missing=()
for name in S3_BACKUP_BUCKET S3_BACKUP_ENDPOINT S3_BACKUP_ACCESS_KEY_ID S3_BACKUP_SECRET_ACCESS_KEY; do
  if [[ -z "${!name:-}" ]]; then
    missing+=("$name")
  fi
done

if (( ${#missing[@]} > 0 )); then
  printf 'Missing R2 backup settings: %s\n' "${missing[*]}" >&2
  exit 1
fi

docker run --rm \
  -e RCLONE_CONFIG_R2_TYPE=s3 \
  -e RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  -e RCLONE_CONFIG_R2_ACCESS_KEY_ID="$S3_BACKUP_ACCESS_KEY_ID" \
  -e RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$S3_BACKUP_SECRET_ACCESS_KEY" \
  -e RCLONE_CONFIG_R2_ENDPOINT="$S3_BACKUP_ENDPOINT" \
  -e RCLONE_CONFIG_R2_REGION="$S3_BACKUP_REGION" \
  -v "${BACKUP_DIR%/}:/backups:ro" \
  rclone/rclone:latest \
  copy /backups "r2:${S3_BACKUP_BUCKET}/${S3_BACKUP_PREFIX}" \
    --checksum \
    --fast-list \
    --transfers 4 \
    --checkers 8
