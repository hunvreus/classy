#!/bin/bash
# A registry can accept the layers and fail while recording the manifest.
set -euo pipefail
image=${1:?Pass the versioned image}
retry() {
  local attempt
  for attempt in 1 2 3; do
    if "$@"; then return 0; fi
    if (( attempt == 3 )); then return 1; fi
    sleep "$((attempt * 5))"
  done
}
retry docker push "$image"
# A successful push may take a moment to become visible. Never push it again just to inspect it.
retry docker buildx imagetools inspect "$image"
