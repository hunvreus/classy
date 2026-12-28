#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/product.sh"

candidate=${1:?Pass an extracted $product.app}
team=${2:?Pass the expected Developer ID team}
[[ "$team" =~ ^[A-Z0-9]{10}$ ]] || exit 2

verifySigner() {
  local app=$1
  local requirement="anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$team\""
  codesign --verify --strict --deep -R="$requirement and identifier \"$bundle\"" "$app"
  codesign --verify --strict -R="$requirement and identifier \"$bundle.drive\"" "$app/Contents/PlugIns/ClassyDrive.appex"
  codesign --verify --strict -R="$requirement" "$app/Contents/MacOS/classy-sync"
}

buildNumber() {
  local build
  build=$(plutil -extract CFBundleVersion raw "$1/Contents/Info.plist")
  [[ "$build" =~ ^[1-9][0-9]{0,8}$ ]] || return 1
  echo "$build"
}

verifySigner "$candidate"
next=$(buildNumber "$candidate")
if [[ -n "${3:-}" ]]; then
  verifySigner "$3"
  current=$(buildNumber "$3")
  if (( next <= current )); then
    echo "Update build $next must exceed installed build $current" >&2
    exit 1
  fi
fi
xcrun stapler validate "$candidate"
spctl --assess --type execute --verbose "$candidate"
