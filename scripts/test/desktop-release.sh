#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{apps/desktop/macos,bin,target/release}
ln -s "$PWD/apps/desktop/hosts" "$root/apps/desktop/hosts"
cp LICENSE "$root/"
cp bin/classy "$root/bin/"
cp apps/desktop/macos/{build.sh,sign.sh,product.sh,release.sh,verify.sh,Info.plist,Classy.icns} "$root/apps/desktop/macos/"
mkdir -p "$root/apps/desktop/macos/provider"
cp -R apps/desktop/macos/provider/{build.sh,Assets.xcassets} "$root/apps/desktop/macos/provider/"
cd "$root"
export CLASSY_APP_PROFILE="$root/app.profile" CLASSY_PROVIDER_PROFILE="$root/provider.profile"
touch "$CLASSY_APP_PROFILE" "$CLASSY_PROVIDER_PROFILE"
export PATH="$root/bin:$PATH"
export CLASSY_SIGN_IDENTITY='Developer ID Application: Test (ABCDE12345)' CLASSY_NOTARY_PROFILE=test
touch target/release/classy-sync
mkdir -p apps/desktop/tauri/target/release
echo editor >apps/desktop/tauri/target/release/classy-desktop
cat > bin/mock <<'MOCK'
#!/bin/bash
set -eu
case "${0##*/}" in
  swiftc) touch "${!#}" ;;
  codesign)
    [[ "$*" != *--sign* || "$*" == *--timestamp* ]]
    while (( $# )); do
      if [[ "$1" == --entitlements ]]; then
        for key in keychain-access-groups com.apple.security.application-groups; do
          test "$(/usr/libexec/PlistBuddy -c "Print :$key:0" "$2")" = "ABCDE12345.${EXPECTED_BUNDLE:-app.classy.desktop}.drive"
        done
      fi
      shift
    done
    ;;
  xcrun)
    case "$1 $2" in
      'actool --platform') exec /usr/bin/xcrun "$@" ;;
      'notarytool submit') echo "{\"status\":\"${RESULT:-Accepted}\"}" ;;
      'stapler staple') touch "$3/ticket" ;;
      'stapler validate') test -f "$3/ticket" ;;
      *) exit 1 ;;
    esac ;;
  spctl) exit "${ASSESS:-0}" ;;
  cargo)
    if [[ "$*" == *apps/desktop/tauri/Cargo.toml* ]]; then
      [[ "$CLASSY_DEFAULT_SERVER" == https://app.classy.md && "$*" == *--release* ]]
    fi
    ;;
  *) exit 1 ;;
esac
MOCK
chmod +x bin/mock
for tool in swiftc codesign xcrun spctl cargo; do ln -s mock "bin/$tool"; done
reject() {
  if "$@"; then echo "Unexpected success: $*" >&2; exit 1; fi
}
reject env CLASSY_SIGN_IDENTITY=- bash apps/desktop/macos/release.sh
reject env RESULT=Invalid bash apps/desktop/macos/release.sh
reject env ASSESS=1 bash apps/desktop/macos/release.sh
! compgen -G '.output/Classy?Editor-*.zip' || exit 1
bash apps/desktop/macos/release.sh
reject bash apps/desktop/macos/release.sh
ditto -x -k .output/Classy?Editor-*.zip extracted
app="extracted/Classy Editor.app"
test "$(plutil -extract ClassyDefaultServer raw "$app/Contents/Info.plist")" = https://app.classy.md
test "$(plutil -extract CFBundleDocumentTypes.0.LSHandlerRank raw "$app/Contents/Info.plist")" = Alternate
test "$(plutil -extract CFBundleDocumentTypes.0.CFBundleTypeRole raw "$app/Contents/Info.plist")" = Editor
test "$(plutil -extract CFBundleDocumentTypes.0.LSItemContentTypes.0 raw "$app/Contents/Info.plist")" = net.daringfireball.markdown
icon=$(plutil -extract CFBundleIconFile raw "$app/Contents/Info.plist")
provider="$app/Contents/PlugIns/ClassyDrive.appex"
test -f "$provider/Contents/MacOS/ClassyDrive"
test -s "$provider/Contents/Resources/Assets.car"
test "$(plutil -extract CFBundleIcons.CFBundlePrimaryIcon.CFBundleSymbolName raw "$provider/Contents/Info.plist")" = Classy
test "$(plutil -extract ClassyKeychainGroup raw "$provider/Contents/Info.plist")" = "ABCDE12345.${EXPECTED_BUNDLE:-app.classy.desktop}.drive"
test "$(plutil -extract ClassyKeychainGroup raw "$app/Contents/Info.plist")" = "ABCDE12345.${EXPECTED_BUNDLE:-app.classy.desktop}.drive"
cmp bin/classy "$app/Contents/Resources/classy"
cmp apps/desktop/tauri/target/release/classy-desktop "$app/Contents/MacOS/Classy"
test ! -d "$app/Contents/Resources/hosts"
test "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$app/Contents/Info.plist")" = app.classy.editor
cmp apps/desktop/macos/Classy.icns "$app/Contents/Resources/$icon"
reject bash apps/desktop/macos/verify.sh "$app" ABCDE12345 "$app"
ditto "$app" new.app
plutil -replace CFBundleVersion -string 999999999 new.app/Contents/Info.plist
bash apps/desktop/macos/verify.sh new.app ABCDE12345 "$app"

export CLASSY_PRODUCT=drive EXPECTED_BUNDLE=app.classy.drive
bash apps/desktop/macos/release.sh
ditto -x -k .output/Classy?Drive-*.zip extracted
drive="extracted/Classy Drive.app"
cmp bin/classy "$drive/Contents/Resources/classy"
test "$(plutil -extract LSUIElement raw "$drive/Contents/Info.plist")" = true
test "$(plutil -extract CFBundleIdentifier raw "$drive/Contents/Info.plist")" = app.classy.drive
test "$(plutil -extract ClassyKeychainGroup raw "$drive/Contents/Info.plist")" = ABCDE12345.app.classy.drive.drive
reject plutil -extract CFBundleDocumentTypes json -o - "$drive/Contents/Info.plist"
