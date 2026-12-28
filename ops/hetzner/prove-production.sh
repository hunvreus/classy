#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
./check-env.sh .env
./status.sh
./smoke-external.sh
