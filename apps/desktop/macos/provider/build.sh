#!/bin/bash
set -euo pipefail
app=${1:?Pass the host .app}
ext="$app/Contents/PlugIns/ClassyDrive.appex"
mkdir -p "$ext/Contents/MacOS"
MACOSX_DEPLOYMENT_TARGET=14.0 cargo build --locked -p classy-sync --lib --release
src=apps/desktop/macos/provider
mkdir -p "$ext/Contents/Resources"
xcrun actool --platform macosx --minimum-deployment-target 14.0 --output-format human-readable-text \
  --compile "$ext/Contents/Resources" "$src/Assets.xcassets"
swiftc -O -application-extension -target "$(uname -m)-apple-macos14.0" -parse-as-library \
  -import-objc-header "$src/provider.h" "$src"/{Registration,Workspace,Items,Bridge,Extension}.swift \
  -Xlinker -e -Xlinker _NSExtensionMain -framework SystemConfiguration -framework Security \
  target/release/libclassy_sync.a -o "$ext/Contents/MacOS/ClassyDrive"
