#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -s) == Linux ]] || exit 1
cargo build --locked --release -p classy-sync
mkdir -p .output
stage=$(mktemp -d .output/drive.XXXXXX)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/classy-drive"
install -m755 target/release/classy-sync apps/desktop/linux/{install.sh,drive.py} "$stage/classy-drive"
install -m644 LICENSE apps/desktop/linux/{tray.py,classy-drive.service} "$stage/classy-drive"
tar -czf ".output/classy-drive-Linux-$(uname -m).tar.gz" -C "$stage" classy-drive
