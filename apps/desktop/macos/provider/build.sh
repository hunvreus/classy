#!/bin/bash
set -euo pipefail
app=${1:?Pass the host .app}
bundle=${2:?Pass the host identifier}
identity=${CLASSY_SIGN_IDENTITY:--}
ext="$app/Contents/PlugIns/ClassyDrive.appex"
info="$app/Contents/Info.plist"
mkdir -p "$ext/Contents/MacOS"
team=UNSIGNED
flags=(--force --options runtime --sign "$identity")
if [[ "$identity" != "-" ]]; then
  team=${CLASSY_TEAM_ID:?Set the Apple team identifier}
  [[ "$team" =~ ^[A-Z0-9]{10}$ ]] || exit 2
  cp "${CLASSY_APP_PROFILE:?Set the host provisioning profile path}" "$app/Contents/embedded.provisionprofile"
  cp "${CLASSY_PROVIDER_PROFILE:?Set the extension provisioning profile path}" "$ext/Contents/embedded.provisionprofile"
  flags+=(--timestamp)
else
  plutil -remove ClassyKeychainGroup "$info" >/dev/null 2>&1 || true
  rm -f "$app/Contents/embedded.provisionprofile" "$ext/Contents/embedded.provisionprofile"
fi
group="$team.$bundle.drive"
cat > "$ext/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Classy Drive</string>
<key>CFBundleIdentifier</key><string>$bundle.drive</string>
<key>CFBundleIcons</key><dict>
<key>CFBundlePrimaryIcon</key><dict><key>CFBundleSymbolName</key><string>Classy</string></dict>
</dict>
<key>CFBundleExecutable</key><string>ClassyDrive</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>CFBundleVersion</key><string>$(plutil -extract CFBundleVersion raw "$info")</string>
<key>CFBundleShortVersionString</key><string>$(plutil -extract CFBundleShortVersionString raw "$info")</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
<key>NSExtension</key><dict>
<key>NSExtensionPointIdentifier</key><string>com.apple.fileprovider-nonui</string>
<key>NSExtensionPrincipalClass</key><string>ClassyProvider</string>
<key>NSExtensionFileProviderDocumentGroup</key><string>$group</string>
<key>NSExtensionFileProviderSupportsEnumeration</key><true/>
</dict></dict></plist>
PLIST
entitlements() {
  local id=$1 file=$2
  plutil -create xml1 "$file"
  if [[ "$identity" != "-" ]]; then
    plutil -replace ClassyKeychainGroup -string "$group" "$3"
    /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $team.$id" \
      -c "Add :com.apple.developer.team-identifier string $team" \
      -c 'Add :keychain-access-groups array' -c "Add :keychain-access-groups:0 string $group" \
      -c 'Add :com.apple.security.application-groups array' -c "Add :com.apple.security.application-groups:0 string $group" "$file"
  fi
}
entitlements "$bundle" "$app.entitlements" "$info"
profile=$(mktemp)
trap 'rm -f "$profile"' EXIT
entitlements "$bundle.drive" "$profile" "$ext/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Add :com.apple.security.app-sandbox bool true' -c 'Add :com.apple.security.network.client bool true' "$profile"
MACOSX_DEPLOYMENT_TARGET=14.0 cargo build --locked -p classy-sync --lib --release
src=apps/desktop/macos/provider
mkdir -p "$ext/Contents/Resources"
xcrun actool --platform macosx --minimum-deployment-target 14.0 --output-format human-readable-text \
  --compile "$ext/Contents/Resources" "$src/Assets.xcassets"
swiftc -O -application-extension -target "$(uname -m)-apple-macos14.0" -parse-as-library \
  -import-objc-header "$src/provider.h" "$src"/{Registration,Workspace,Items,Bridge,Extension}.swift \
  -Xlinker -e -Xlinker _NSExtensionMain -framework SystemConfiguration -framework Security \
  target/release/libclassy_sync.a -o "$ext/Contents/MacOS/ClassyDrive"
codesign "${flags[@]}" --entitlements "$profile" "$ext"
