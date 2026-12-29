#!/bin/bash
# A registry can accept the layers and fail while recording the manifest.
set -euo pipefail
image=${1:?Pass the versioned image}
for attempt in 1 2 3; do
  if docker push "$image"; then
    docker buildx imagetools inspect "$image"
    exit 0
  fi
  if (( attempt == 3 )); then exit 1; fi
  sleep "$((attempt * 5))"
done
