#!/bin/bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
[[ $(uname -s) == Linux ]] || { echo "Build this package on Linux" >&2; exit 1; }
command -v fusermount3 >/dev/null && [[ -c /dev/fuse ]] || { echo "Classy Drive needs FUSE 3 and /dev/fuse" >&2; exit 1; }
systemctl --user show-environment >/dev/null || { echo "Start a systemd user session first" >&2; exit 1; }
engine="$src/classy-sync"
if [[ ! -x "$engine" ]]; then
  cd "$src/../../.."
  cargo build --locked --release -p classy-sync
  engine="$PWD/target/release/classy-sync"
fi
base="$HOME/.local/libexec/classy-drive"
install -d "$base" "$HOME/.local/bin" "$HOME/.config/systemd/user"
install -m755 "$engine" "$src/drive.py" "$base/"
install -m644 "$src/tray.py" "$base/"
install -m644 "$src/classy-drive.service" "$HOME/.config/systemd/user/"
ln -sfn "$base/drive.py" "$HOME/.local/bin/classy-drive"
install -d "$HOME/.local/share/applications"
cat >"$HOME/.local/share/applications/classy-drive.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Classy Drive
Exec="$base/drive.py" tray
Icon=folder-remote
Terminal=false
Categories=Network;FileTransfer;
DESKTOP
systemctl --user daemon-reload
systemctl --user try-restart classy-drive.service
echo "Run ~/.local/bin/classy-drive setup or ~/.local/bin/classy-drive tray"
echo "For startup at boot and after logout, enable lingering with loginctl enable-linger $USER"
