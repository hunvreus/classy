#!/usr/bin/env bash

DEPLOY_LOCK_DIR="${DEPLOY_LOCK_DIR:-.deploy.lock}"

acquire_deploy_lock() {
  if mkdir "$DEPLOY_LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$DEPLOY_LOCK_DIR/pid"
    trap release_deploy_lock EXIT
    return 0
  fi

  local holder="unknown"
  if [[ -f "$DEPLOY_LOCK_DIR/pid" ]]; then
    holder="$(cat "$DEPLOY_LOCK_DIR/pid" 2>/dev/null || echo unknown)"
  fi

  echo "Another deploy operation is already running; lock=$DEPLOY_LOCK_DIR pid=$holder" >&2
  echo "If this is stale, remove $DEPLOY_LOCK_DIR after confirming no deploy is active." >&2
  return 1
}

release_deploy_lock() {
  rm -rf "$DEPLOY_LOCK_DIR"
}
