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

STATUS_HEALTHCHECK_URL="${STATUS_HEALTHCHECK_URL:-$(env_value STATUS_HEALTHCHECK_URL)}"
MIN_FREE_GB="${MIN_FREE_GB:-10}"

ping_status_healthcheck() {
  local suffix="$1"
  [[ -n "$STATUS_HEALTHCHECK_URL" ]] || return 0

  if ! curl -fsS --max-time 10 -o /dev/null "${STATUS_HEALTHCHECK_URL%/}${suffix}"; then
    echo "warning: failed to ping status healthcheck ${suffix:-/}" >&2
  fi
}

on_exit() {
  local status="$?"
  if [[ "$status" -eq 0 ]]; then
    ping_status_healthcheck ""
  else
    ping_status_healthcheck "/fail"
  fi
}

trap on_exit EXIT
ping_status_healthcheck "/start"

docker compose ps
docker compose ps --status running --services | grep -Fxq caddy
echo "Disk headroom:"
free_gb="$(df -BG /opt 2>/dev/null | awk 'NR == 2 { gsub(/G/, "", $4); print $4 }')"
if [[ "$free_gb" =~ ^[0-9]+$ ]]; then
  echo "${free_gb}GB free on /opt"
  (( free_gb >= MIN_FREE_GB ))
else
  echo "could not determine free disk space for /opt" >&2
  exit 1
fi

echo
docker compose exec -T app node -e "const headers = {}; if (process.env.READINESS_TOKEN) headers['X-Readiness-Token'] = process.env.READINESS_TOKEN; fetch('http://127.0.0.1:3000/api/ready', { headers }).then(async (response) => { console.log(response.status, await response.text()); process.exit(response.ok ? 0 : 1) }).catch((error) => { console.error(error); process.exit(1) })"
