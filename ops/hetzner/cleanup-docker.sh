#!/usr/bin/env bash
set -euo pipefail

KEEP_CLASSY_IMAGES="${KEEP_CLASSY_IMAGES:-5}"
BUILD_CACHE_UNTIL="${BUILD_CACHE_UNTIL:-168h}"

if ! [[ "$KEEP_CLASSY_IMAGES" =~ ^[0-9]+$ ]]; then
  echo "KEEP_CLASSY_IMAGES must be a non-negative integer." >&2
  exit 1
fi

used_image_ids="$(docker ps -a -q | xargs -r docker inspect --format '{{.Image}}' | sort -u)"
kept=0

while IFS=$'\t' read -r _created image_id image_ref; do
  [[ -z "$image_id" || -z "$image_ref" ]] && continue

  full_image_id="$(docker image inspect --format '{{.Id}}' "$image_ref" 2>/dev/null || true)"
  if [[ -n "$full_image_id" ]] && grep -qx "$full_image_id" <<<"$used_image_ids"; then
    echo "keep used image $image_ref"
    continue
  fi

  if (( kept < KEEP_CLASSY_IMAGES )); then
    echo "keep recent image $image_ref"
    kept=$((kept + 1))
    continue
  fi

  echo "remove old image $image_ref"
  docker image rm "$image_ref" >/dev/null || true
done < <(docker image ls classy --format '{{.CreatedAt}}\t{{.ID}}\t{{.Repository}}:{{.Tag}}' | sort -r)

docker builder prune --force --filter "until=${BUILD_CACHE_UNTIL}" >/dev/null
