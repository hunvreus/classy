#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $(uname -s) == Darwin ]]; then export MACOSX_DEPLOYMENT_TARGET=14.0; fi
cargo build --release --locked -p classy-sync
mkdir -p .output
stage=$(mktemp -d .output/cli.XXXXXX)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/classy-cli"
install -m755 bin/classy target/release/classy-sync "$stage/classy-cli/"
install -m644 LICENSE "$stage/classy-cli/"
archive=".output/classy-cli-$(uname -s)-$(uname -m).tar.gz"
COPYFILE_DISABLE=1 LC_ALL=C tar -czf "$stage/tools.tar.gz" -C "$stage" classy-cli
mv "$stage/tools.tar.gz" "$archive"
echo "$archive"
