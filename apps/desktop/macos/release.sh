#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/product.sh"
cd "$(dirname "$0")/../../.."

identity=${CLASSY_SIGN_IDENTITY:?Set the full Developer ID Application identity}
profile=${CLASSY_NOTARY_PROFILE:?Set the notarytool Keychain profile}
if [[ ! "$identity" =~ ^Developer\ ID\ Application:\ .+\ \(([A-Z0-9]{10})\)$ ]]; then
  echo "Expected Developer ID Application: Name (TEAMID)" >&2
  exit 2
fi
team=${BASH_REMATCH[1]}
export CLASSY_TEAM_ID="$team"
version=$(plutil -extract CFBundleShortVersionString raw apps/desktop/macos/Info.plist)
build=$(plutil -extract CFBundleVersion raw apps/desktop/macos/Info.plist)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$build" =~ ^[1-9][0-9]{0,8}$ ]] || exit 2
mkdir -p .output
archive=".output/$product-$version-$build-$(uname -m).zip"
[[ ! -e "$archive" ]] || { echo "$archive already exists" >&2; exit 1; }
stage=$(mktemp -d .output/release.XXXXXX)
trap 'rm -rf "$stage"' EXIT
CLASSY_DEFAULT_SERVER="${CLASSY_DEFAULT_SERVER:-https://app.classy.md}" bash apps/desktop/macos/build.sh "$stage"
app="$stage/$product.app"
credentials=(--keychain-profile "$profile")
if [[ -n "${CLASSY_NOTARY_KEYCHAIN:-}" ]]; then credentials+=(--keychain "$CLASSY_NOTARY_KEYCHAIN"); fi
xcrun notarytool submit "$stage/$product.zip" "${credentials[@]}" --wait --output-format json > "$stage/result.json"
if [[ $(plutil -extract status raw "$stage/result.json") != Accepted ]]; then
  cat "$stage/result.json" >&2
  exit 1
fi
xcrun stapler staple "$app"
ditto -c -k --keepParent "$app" "$stage/signed.zip"
ditto -x -k "$stage/signed.zip" "$stage/check"
bash apps/desktop/macos/verify.sh "$stage/check/$product.app" "$team"
ln "$stage/signed.zip" "$archive"
LC_ALL=C shasum -a 256 "$archive"
