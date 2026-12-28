#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/product.sh"
cd "$(dirname "$0")/../../.."
output=${1:-.output}
mkdir -p "$output"
stage=$(mktemp -d "$output/build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/$product.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
export CLASSY_DEFAULT_SERVER="${CLASSY_DEFAULT_SERVER:-https://app.classy.md}"
cp apps/desktop/macos/Classy.icns "$app/Contents/Resources/"
cp LICENSE "$app/Contents/Resources/"
install -m755 bin/classy "$app/Contents/Resources/classy"
export MACOSX_DEPLOYMENT_TARGET=14.0
cargo build --release --locked -p classy-sync
cp target/release/classy-sync "$app/Contents/MacOS/"
plist="$app/Contents/Info.plist"
cp apps/desktop/macos/Info.plist "$plist"
plutil -replace CFBundleIdentifier -string "$bundle" "$plist"
plutil -insert CFBundleURLTypes -json '[{"CFBundleURLSchemes":["app.classy.'"$client"'"],"CFBundleTypeRole":"Editor"}]' "$plist"
plutil -insert ClassyDefaultServer -string "$CLASSY_DEFAULT_SERVER" "$plist"
plutil -replace CFBundleName -string "$product" "$plist"
if [[ "$bundle" == app.classy.drive ]]; then
  plutil -insert LSUIElement -bool YES "$plist"
else
  plutil -insert CFBundleDocumentTypes -json '[{
    "CFBundleTypeName": "Markdown document",
    "CFBundleTypeRole": "Editor",
    "LSHandlerRank": "Alternate",
    "LSItemContentTypes": ["net.daringfireball.markdown"]
  }]' "$plist"
  plutil -insert UTImportedTypeDeclarations -json '[{
    "UTTypeIdentifier": "net.daringfireball.markdown",
    "UTTypeConformsTo": ["public.plain-text"],
    "UTTypeTagSpecification": {
      "public.filename-extension": ["md", "markdown", "mdown"],
      "public.mime-type": "text/markdown"
    }
  }]' "$plist"
fi
if [[ "$client" == drive ]]; then
  node apps/desktop/hosts/build.mjs "$app/Contents/Resources/hosts"
  swiftc -swift-version 6 -O -target "$(uname -m)-apple-macos14.0" apps/desktop/macos/*.swift apps/desktop/macos/provider/{Host,Registration}.swift -o "$app/Contents/MacOS/Classy"
else
  cargo build --locked --release --manifest-path apps/desktop/tauri/Cargo.toml
  install -m755 apps/desktop/tauri/target/release/classy-desktop "$app/Contents/MacOS/Classy"
fi
identity="${CLASSY_SIGN_IDENTITY:--}"
flags=(--force --options runtime)
if [[ "$identity" != - ]]; then flags+=(--timestamp); fi
bash apps/desktop/macos/provider/build.sh "$app" "$bundle"
codesign "${flags[@]}" --sign "$identity" "$app/Contents/MacOS/classy-sync"
codesign "${flags[@]}" --sign "$identity" --entitlements "$app.entitlements" "$app"
rm "$app.entitlements"
codesign --verify --strict --deep "$app"
ditto -c -k --keepParent "$app" "$stage/$product.zip"
if [[ -e "$output/$product.app" ]]; then mv "$output/$product.app" "$stage/previous.app"; fi
mv "$app" "$output/$product.app"
mv "$stage/$product.zip" "$output/$product.zip"
