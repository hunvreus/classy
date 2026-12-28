#!/bin/bash
set -euo pipefail
root="$(mktemp -d)"
mounted=false
cleanup() {
  if "$mounted"; then
    hdiutil detach "$root/volume" || return 1
  fi
  rm -rf "$root"
}
trap cleanup EXIT
cat apps/desktop/macos/provider/Registration.swift apps/desktop/macos/Replica.swift scripts/test/keychain.swift > "$root/main.swift"
swiftc -swift-version 6 "$root/main.swift" -o "$root/keychain"
"$root/keychain"
mkdir "$root/volume"
hdiutil create -quiet -size 16m -fs HFS+ -volname "Classy-$$" "$root/test.dmg"
hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "$root/volume" "$root/test.dmg"
mounted=true
node scripts/test/mac-storage.mjs "$root/volume"
