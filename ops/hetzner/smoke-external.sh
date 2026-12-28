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

CLASSY_DOMAIN="${CLASSY_DOMAIN:-$(env_value CLASSY_DOMAIN)}"
READINESS_TOKEN="${READINESS_TOKEN:-$(env_value READINESS_TOKEN)}"

if [[ -z "$CLASSY_DOMAIN" ]]; then
  echo "Set CLASSY_DOMAIN or run from ops/hetzner with .env present." >&2
  exit 1
fi

base_url="https://${CLASSY_DOMAIN}"

check_status() {
  local label="$1"
  local expected="$2"
  shift 2
  local status

  status="$(curl -sS -o /tmp/classy-smoke-body.txt -w '%{http_code}' "$@")"
  if [[ "$status" != "$expected" ]]; then
    echo "error: $label returned HTTP $status, expected $expected" >&2
    sed -n '1,20p' /tmp/classy-smoke-body.txt >&2 || true
    exit 1
  fi

  echo "ok: $label returned HTTP $status"
}

check_status "app health" 200 "${base_url}/api/health"
check_status "readiness without token" 401 "${base_url}/api/ready"

if [[ -n "$READINESS_TOKEN" ]]; then
  check_status "readiness with token" 200 -H "X-Readiness-Token: ${READINESS_TOKEN}" "${base_url}/api/ready"
else
  echo "warning: READINESS_TOKEN is unset; skipping authenticated readiness check" >&2
fi

echo "External smoke passed for ${base_url}."
