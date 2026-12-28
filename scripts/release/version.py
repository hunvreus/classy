"""Verify the checked-out release tag before building any artifacts."""

import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path

INFO = Path("apps/desktop/macos/Info.plist")


def git(*args):
    return subprocess.check_output(["git", *args])


def build_number(info, source):
    value = info["CFBundleVersion"]
    if not re.fullmatch(r"[1-9][0-9]{0,8}", str(value)):
        raise SystemExit(f"Invalid CFBundleVersion in {source}")
    return int(value)


def check(tag, scope):
    if scope not in ("core", "full"):
        raise SystemExit("Expected CLASSY_RELEASE_SCOPE=core or full")
    for path in (Path("package.json"), Path("apps/desktop/tauri/tauri.conf.json")):
        if tag != "v" + json.loads(path.read_text())["version"]:
            raise SystemExit(f"Tag {tag} does not match {path}")
    info = plistlib.loads(INFO.read_bytes())
    if tag != "v" + info["CFBundleShortVersionString"]:
        raise SystemExit(f"Tag {tag} does not match {INFO}")
    if scope == "core":
        return

    build = build_number(info, INFO)
    releases = git("tag", "--list", "--merged", "HEAD", "v[0-9]*", "[0-9]*")
    for old in releases.decode().splitlines():
        if old == tag:
            continue
        ref = f"refs/tags/{old}"
        # Earlier server-only releases predate the desktop apps.
        if not git("ls-tree", "--name-only", ref, "--", INFO):
            continue
        previous = build_number(plistlib.loads(git("show", f"{ref}:{INFO}")), old)
        if build <= previous:
            raise SystemExit(f"Mac build {build} must exceed build {previous} from {old}")


if __name__ == "__main__":
    check(*sys.argv[1:])
