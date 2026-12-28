#!/usr/bin/env bash
set -euo pipefail

secret() {
  openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n'
}

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to generate production secrets." >&2
  exit 1
fi

cat <<EOF
BETTER_AUTH_SECRET=$(secret)
READINESS_TOKEN=$(secret)
COLLAB_TOKEN_SECRET=$(secret)
COLLAB_INTERNAL_SECRET=$(secret)
EOF
