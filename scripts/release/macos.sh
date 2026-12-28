#!/bin/bash
# Run on an ephemeral macOS release runner with a dedicated signing environment.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || {
  echo "Use pnpm release:desktop or pnpm release:drive for local signing." >&2
  exit 2
}
for key in CLASSY_SIGN_IDENTITY DEVELOPER_ID_P12 P12_PASSWORD NOTARY_KEY NOTARY_KEY_ID NOTARY_ISSUER APP_PROFILE PROVIDER_PROFILE; do
  [[ -n ${!key:-} ]] || { echo "Missing signing input $key" >&2; exit 2; }
done
umask 077
work=$(mktemp -d)
keychain="$work/signing.keychain-db"
password=$(openssl rand -hex 32)
cleanup() {
  security delete-keychain "$keychain" || true
  rm -rf "$work"
}
trap cleanup EXIT
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security list-keychains -d user -s "$keychain"
printf '%s' "$DEVELOPER_ID_P12" | base64 -D > "$work/signing.p12"
security import "$work/signing.p12" -k "$keychain" -P "$P12_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
export CLASSY_NOTARY_PROFILE=classy-ci
printf '%s' "$NOTARY_KEY" | base64 -D > "$work/AuthKey.p8"
xcrun notarytool store-credentials "$CLASSY_NOTARY_PROFILE" --keychain "$keychain" \
  --key "$work/AuthKey.p8" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER"
export CLASSY_NOTARY_KEYCHAIN="$keychain"
export CLASSY_APP_PROFILE="$work/app.provisionprofile"
export CLASSY_PROVIDER_PROFILE="$work/provider.provisionprofile"
printf '%s' "$APP_PROFILE" | base64 -D > "$CLASSY_APP_PROFILE"
printf '%s' "$PROVIDER_PROFILE" | base64 -D > "$CLASSY_PROVIDER_PROFILE"
unset NOTARY_KEY DEVELOPER_ID_P12 P12_PASSWORD APP_PROFILE PROVIDER_PROFILE
bash apps/desktop/macos/release.sh
