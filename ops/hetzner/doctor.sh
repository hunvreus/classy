#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/classy/current}"
DEPLOY_USER="${DEPLOY_USER:-classy}"
MIN_FREE_GB="${MIN_FREE_GB:-10}"

errors=()
warnings=()

pass() {
  echo "ok: $1"
}

warn() {
  warnings+=("$1")
  echo "warning: $1" >&2
}

fail() {
  errors+=("$1")
  echo "error: $1" >&2
}

have_command() {
  command -v "$1" >/dev/null 2>&1
}

require_command() {
  if have_command "$1"; then
    pass "$1 is installed"
  else
    fail "$1 is not installed"
  fi
}

require_systemd_active() {
  local service="$1"
  if systemctl is-active --quiet "$service"; then
    pass "$service is active"
  else
    fail "$service is not active"
  fi
}

require_value() {
  local label="$1"
  local value="$2"
  if [[ -n "$value" ]]; then
    pass "$label"
  else
    fail "$label"
  fi
}

require_command docker
require_command curl

if docker compose version >/dev/null 2>&1; then
  pass "docker compose plugin is available"
else
  fail "docker compose plugin is not available"
fi

require_systemd_active docker
require_systemd_active fail2ban

if systemctl is-active --quiet ufw; then
  pass "ufw is active"
else
  fail "ufw is not active"
fi

if ufw status | grep -Eq '(^|[[:space:]])(80/tcp|80)[[:space:]]+ALLOW'; then
  pass "ufw allows HTTP"
else
  fail "ufw does not allow HTTP"
fi

if ufw status | grep -Eq '(^|[[:space:]])(443/tcp|443)[[:space:]]+ALLOW'; then
  pass "ufw allows HTTPS"
else
  fail "ufw does not allow HTTPS"
fi

if ufw status | grep -Eq '(^|[[:space:]])(22/tcp|OpenSSH|22)[[:space:]]+ALLOW'; then
  pass "ufw allows SSH"
else
  fail "ufw does not allow SSH"
fi

if id "$DEPLOY_USER" >/dev/null 2>&1; then
  pass "$DEPLOY_USER user exists"
else
  fail "$DEPLOY_USER user does not exist"
fi

if id -nG "$DEPLOY_USER" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
  pass "$DEPLOY_USER is in docker group"
else
  fail "$DEPLOY_USER is not in docker group"
fi

if [[ -s "/home/${DEPLOY_USER}/.ssh/authorized_keys" ]]; then
  pass "$DEPLOY_USER has SSH authorized_keys"
else
  warn "$DEPLOY_USER has no SSH authorized_keys"
fi

if [[ -n "$(swapon --show --noheadings 2>/dev/null)" ]]; then
  pass "swap is active"
else
  warn "swap is not active; Docker builds may be less stable on small servers"
fi

if sshd -T 2>/dev/null | grep -qx 'passwordauthentication no'; then
  pass "SSH password authentication is disabled"
else
  fail "SSH password authentication is not disabled"
fi

if sshd -T 2>/dev/null | grep -Eqx 'permitrootlogin (no|prohibit-password|without-password)'; then
  pass "root password SSH login is disabled"
else
  fail "root password SSH login is not disabled"
fi

if [[ -d /opt/classy ]]; then
  pass "/opt/classy exists"
else
  fail "/opt/classy does not exist"
fi

if [[ -d "$APP_DIR" ]]; then
  pass "$APP_DIR exists"
else
  warn "$APP_DIR does not exist yet"
fi

if [[ -d "$APP_DIR/ops/hetzner" ]]; then
  pass "$APP_DIR/ops/hetzner exists"
else
  warn "$APP_DIR/ops/hetzner does not exist yet"
fi

free_gb="$(df -BG /opt 2>/dev/null | awk 'NR == 2 { gsub(/G/, "", $4); print $4 }')"
if [[ "$free_gb" =~ ^[0-9]+$ ]]; then
  if (( free_gb >= MIN_FREE_GB )); then
    pass "/opt has at least ${MIN_FREE_GB}GB free"
  else
    fail "/opt has ${free_gb}GB free; expected at least ${MIN_FREE_GB}GB"
  fi
else
  warn "could not determine free disk space for /opt"
fi

if [[ -f "$APP_DIR/ops/hetzner/.env" ]]; then
  if "$APP_DIR/ops/hetzner/check-env.sh" "$APP_DIR/ops/hetzner/.env"; then
    pass "deploy .env preflight passed"
  else
    fail "deploy .env preflight failed"
  fi
else
  warn "$APP_DIR/ops/hetzner/.env does not exist yet"
fi

require_value "hostname is set" "$(hostname)"

if (( ${#warnings[@]} > 0 )); then
  echo
  echo "Warnings:"
  printf ' - %s\n' "${warnings[@]}"
fi

if (( ${#errors[@]} > 0 )); then
  echo
  echo "Doctor failed:"
  printf ' - %s\n' "${errors[@]}"
  exit 1
fi

echo
echo "Doctor passed."
