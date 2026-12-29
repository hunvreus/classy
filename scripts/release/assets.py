"""Stage only the expected, non-empty release files, using URL-safe asset names."""

import argparse
import filecmp
import hashlib
import json
import os
import plistlib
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


def stage(source: Path, output: Path, scope: str, *, require_image=True):
    if scope not in ("core", "full"):
        raise ValueError("Expected core or full")
    assets = CORE if scope == "core" else CORE | DESKTOP
    expected = set(assets)
    if require_image:
        expected.add("container.gz")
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


def verify_draft(source: Path, output: Path, draft: Path):
    # Only the notarized Mac archives come from the local signer. Rebuild the
    # rest of the manifest from this tag's CI artifacts, including the checksums.
    for before, after in DESKTOP.items():
        if after.endswith("-macOS-arm64.zip"):
            archive = draft / after
            if archive.is_symlink() or not archive.is_file():
                raise ValueError(f"Missing signed archive {after}")
            os.link(archive, source / before)
    stage(source, output, "full")
    expected = {f.name for f in output.iterdir()}
    if {f.name for f in draft.iterdir()} != expected:
        raise ValueError("Unexpected draft asset set")
    for name in expected:
        file = draft / name
        if file.is_symlink() or not file.is_file() or not filecmp.cmp(file, output / name, shallow=False):
            raise ValueError(f"Draft differs from release artifacts: {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("scope", choices=["core", "full"])
    parser.add_argument("--draft", type=Path)
    args = parser.parse_args()
    if args.draft:
        if args.scope != "full":
            parser.error("Local signing requires a full release")
        verify_draft(Path("artifacts"), Path("assets"), args.draft)
    else:
        stage(Path("artifacts"), Path("assets"), args.scope)
