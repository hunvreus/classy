"""Stage only the expected, non-empty release files, using URL-safe asset names."""

import hashlib
import json
import os
import plistlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLI = json.loads((ROOT / "apps/cli/package.json").read_text())
INFO = plistlib.loads((ROOT / "apps/desktop/macos/Info.plist").read_bytes())
MAC = f'{INFO["CFBundleShortVersionString"]}-{INFO["CFBundleVersion"]}-arm64.zip'
AGENT = f'{CLI["name"]}-{CLI["version"]}.tgz'
CORE = {
    AGENT: AGENT,
    "classy-cli-Linux-x86_64.tar.gz": "classy-cli-Linux-x86_64.tar.gz",
    "classy-cli-Darwin-arm64.tar.gz": "classy-cli-Darwin-arm64.tar.gz",
}
DESKTOP = {
    "Classy-Editor-Linux-x86_64.deb": "Classy-Editor-Linux-x86_64.deb",
    "Classy-Editor-Windows-x86_64.exe": "Classy-Editor-Windows-x86_64.exe",
    f"Classy Editor-{MAC}": "Classy-Editor-macOS-arm64.zip",
    f"Classy Drive-{MAC}": "Classy-Drive-macOS-arm64.zip",
    "Classy Drive-Windows.zip": "Classy-Drive-Windows-x86_64.zip",
    "classy-drive-Linux-x86_64.tar.gz": "classy-drive-Linux-x86_64.tar.gz",
}


def stage(source: Path, output: Path, scope: str):
    if scope not in ("core", "full"):
        raise ValueError("Expected core or full")
    assets = CORE if scope == "core" else CORE | DESKTOP
    expected = set(assets) | {"container.gz"}
    actual = {file.name for file in source.iterdir()}
    if expected != actual:
        raise ValueError(f"Missing {sorted(expected - actual)}, unexpected {sorted(actual - expected)}")
    for name in expected:
        file = source / name
        if file.is_symlink() or not file.is_file() or not file.stat().st_size:
            raise ValueError(f"Invalid or empty artifact {name}")
    output.mkdir()
    with (output / "SHA256SUMS").open("x") as checksums:
        for before, after in sorted(assets.items()):
            os.link(source / before, output / after)
            with (output / after).open("rb") as file:
                digest = hashlib.file_digest(file, "sha256").hexdigest()
            checksums.write(f"{digest}  {after}\n")


if __name__ == "__main__":
    stage(Path("artifacts"), Path("assets"), sys.argv[1])
