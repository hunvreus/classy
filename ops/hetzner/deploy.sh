#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

source ./deploy-lock.sh
acquire_deploy_lock

if [[ ! -f .env ]]; then
  echo "Missing ops/hetzner/.env. Copy .env.example to .env and fill production secrets." >&2
  exit 1
fi

./check-env.sh .env

docker compose config --quiet
image=$(docker compose config --images app)
if [[ "$image" == classy:local ]]; then
  docker compose build --pull app
elif ! docker image inspect "$image" >/dev/null 2>&1; then
  echo "Missing Classy image $image. Pull or load the exact image before deploying." >&2
  exit 1
fi
docker compose up -d --wait --no-build --remove-orphans
./status.sh
