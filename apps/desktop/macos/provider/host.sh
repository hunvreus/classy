#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
swiftc -target "$2-apple-macos14.0" -O -D TAURI -emit-library -static -module-name ClassyHost Host.swift Registration.swift Workspace.swift -o "$1/libclassy_host.a"
