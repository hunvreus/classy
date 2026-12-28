#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env}"
if [[ "$ENV_FILE" == "-" ]]; then
  source_text="$(cat)"
elif [[ "$ENV_FILE" != /* ]]; then
  ENV_FILE="$(pwd)/$ENV_FILE"
fi

cd "$(dirname "$0")"

if [[ "$ENV_FILE" != "-" && ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE. Copy .env.example to .env and fill production secrets." >&2
  exit 1
fi

if [[ "$ENV_FILE" != "-" ]]; then source_text="$(cat "$ENV_FILE")"; fi

errors=()
warnings=()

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
  ' <<< "$source_text"
}

require_value() {
  local name="$1"
  local value
  value="$(env_value "$name")"
  if [[ -z "$value" ]]; then
    errors+=("$name is required")
  elif [[ "$value" == *replace* || "$value" == *example.com* ]]; then
    errors+=("$name still looks like a placeholder")
  fi
}

require_secret() {
  local name="$1"
  local value
  value="$(env_value "$name")"
  require_value "$name"
  if [[ -n "$value" && ${#value} -lt 32 ]]; then
    errors+=("$name should be at least 32 characters")
  fi
}

require_value ACME_EMAIL
require_value CLASSY_DOMAIN
if [[ -n "$(env_value DATABASE_URL)" || -n "$(env_value APP_STORAGE_DRIVER)" ]]; then
  errors+=("Use CLASSY_DATA_VOLUME for the SQLite database and files")
fi
require_value BETTER_AUTH_URL
require_secret BETTER_AUTH_SECRET
require_secret COLLAB_TOKEN_SECRET
require_secret COLLAB_INTERNAL_SECRET
require_secret READINESS_TOKEN

classy_domain="$(env_value CLASSY_DOMAIN)"
better_auth_url="$(env_value BETTER_AUTH_URL)"
email_provider="$(env_value EMAIL_PROVIDER)"
backup_storage_bucket="$(env_value S3_BACKUP_BUCKET)"

if [[ "$better_auth_url" != "https://$classy_domain" ]]; then
  errors+=("BETTER_AUTH_URL must be https://$classy_domain for production cookies and redirects")
fi

if [[ "$classy_domain" == "localhost" || "$classy_domain" == "127.0.0.1" || "$classy_domain" == *"://"* || "$classy_domain" == *"/"* ]]; then
  errors+=("CLASSY_DOMAIN must be a bare production hostname, not a URL or localhost")
fi

if [[ "$better_auth_url" == http://* ]]; then
  errors+=("BETTER_AUTH_URL must use https in production")
fi

case "$email_provider" in
  resend)
    require_value RESEND_API_KEY
    ;;
  smtp)
    require_value SMTP_HOST
    require_value SMTP_USER
    require_value SMTP_PASS
    ;;
  "" | none)
    warnings+=("EMAIL_PROVIDER is unset/none; invite and notification email delivery will not be production-ready")
    ;;
  *)
    warnings+=("EMAIL_PROVIDER=${email_provider} is not recognized by this deploy preflight")
    ;;
esac

if [[ -n "$backup_storage_bucket" ]]; then
  require_value S3_BACKUP_ENDPOINT
  require_value S3_BACKUP_ACCESS_KEY_ID
  require_value S3_BACKUP_SECRET_ACCESS_KEY
fi

if [[ "$(env_value GOOGLE_CLIENT_ID)" == "" || "$(env_value GOOGLE_CLIENT_SECRET)" == "" ]]; then
  warnings+=("Google OAuth is not configured")
fi

if [[ "$(env_value GITHUB_CLIENT_ID)" == "" || "$(env_value GITHUB_CLIENT_SECRET)" == "" ]]; then
  warnings+=("GitHub OAuth is not configured")
fi

if (( ${#warnings[@]} > 0 )); then
  for warning in "${warnings[@]}"; do
    echo "warning: $warning" >&2
  done
fi

if (( ${#errors[@]} > 0 )); then
  for error in "${errors[@]}"; do
    echo "error: $error" >&2
  done
  exit 1
fi

echo "Environment preflight passed for $ENV_FILE."
