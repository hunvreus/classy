#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
for script in ../run *.sh; do bash -n "$script"; done
docker compose --env-file .env.example config --quiet
docker compose --env-file .env.example run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile
docker compose --env-file .env.example build app
