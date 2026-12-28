#!/bin/bash
set -euo pipefail
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
cargo test --locked --manifest-path apps/desktop/tauri/Cargo.toml
swiftc -swift-version 6 scripts/test/desktop-drive.swift apps/desktop/macos/provider/{Items,Registration,Workspace}.swift -o "$root/drive-test"
"$root/drive-test"
swiftc -typecheck -application-extension -target "$(uname -m)-apple-macos14.0" -import-objc-header apps/desktop/macos/provider/provider.h apps/desktop/macos/provider/{Registration,Workspace,Items,Bridge,Extension}.swift
node apps/desktop/hosts/build.mjs "$root/hosts"
cat apps/desktop/macos/main.swift scripts/test/desktop.swift > "$root/main.swift"
swiftc -swift-version 6 -D DESKTOP_TEST "$root/main.swift" apps/desktop/macos/{Account,Replica,DriveLogin,DriveWatch,Login,Servers}.swift apps/desktop/macos/provider/{Registration,Host}.swift -o "$root/lifecycle"
"$root/lifecycle" sign-in
if [[ "${1:-}" == --drive-only ]]; then
  MACOSX_DEPLOYMENT_TARGET=14.0 cargo build --locked -p classy-sync
  swiftc -swift-version 6 -target "$(uname -m)-apple-macos14.0" -import-objc-header apps/desktop/macos/provider/provider.h \
    scripts/test/desktop-provider.swift apps/desktop/macos/provider/{Items,Workspace,Bridge}.swift \
    target/debug/libclassy_sync.a -framework SystemConfiguration -framework Security -o "$root/provider"
  CLASSY_TEST_PROVIDER="$root/provider" node scripts/test/accounts.mjs --tree-only --node-only
  exit 0
fi
cp ".output/Classy Drive.app/Contents/MacOS/classy-sync" "$root/"
CLASSY_DESKTOP_TEST="$root/lifecycle" pnpm test:accounts "$@"
