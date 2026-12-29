"""Finish the protected, locally signed release and verify the public download URLs."""

import hashlib
import json
import os
import sys
import time
from pathlib import Path
from urllib.request import urlopen

from verified import api, digest, from_tag, read


def publish(tag, sha, files):
    _, checksum, _ = from_tag(tag, sha)
    if digest(files / "SHA256SUMS") != checksum or api(f"commits/{tag}")["sha"] != sha:
        raise ValueError("Tag or manifest changed before publication")
    draft = json.loads(read("gh", "release", "view", tag, "--json", "assets,isDraft,tagName"))
    if not draft["isDraft"] or draft["tagName"] != tag:
        raise ValueError("Expected the approved draft")
    expected = {p.name: "sha256:" + digest(p) for p in files.iterdir()}
    if {a["name"]: a["digest"] for a in draft["assets"]} != expected:
        raise ValueError("Draft assets changed before publication")
    latest = read("gh", "release", "list", "--json", "isLatest,tagName", "--jq", ".[] | select(.isLatest) | .tagName")
    if latest and tuple(map(int, latest.removeprefix("v").split("."))) >= tuple(map(int, tag[1:].split("."))):
        raise ValueError("Refusing to replace a newer release")
    print(read("gh", "release", "edit", tag, "--draft=false", "--latest"))


def check_public(repo, tag, checksums):
    root = f"https://github.com/{repo}/releases/latest/download/"
    for delay in (0, 3, 10, 30):
        time.sleep(delay)
        try:
            with urlopen(root + "SHA256SUMS", timeout=30) as response:
                if response.read() != checksums:
                    raise ValueError(f"Latest release is not {tag}")
            for line in checksums.decode().splitlines():
                expected, name = line.split("  ")
                with urlopen(root + name, timeout=90) as response:
                    if hashlib.file_digest(response, "sha256").hexdigest() != expected:
                        raise ValueError(f"Incorrect public file {name}")
            return
        except (OSError, ValueError):
            if delay == 30:
                raise


if __name__ == "__main__":
    repo, tag = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_REF_NAME"]
    if sys.argv[1:] == ["--check"]:
        checksums = api("releases/latest")
        if checksums["tag_name"] != tag:
            raise ValueError("Unexpected latest release")
        with urlopen(f"https://github.com/{repo}/releases/download/{tag}/SHA256SUMS", timeout=30) as response:
            manifest = response.read()
    elif not sys.argv[1:]:
        publish(tag, os.environ["GITHUB_SHA"], Path("assets"))
        manifest = Path("assets/SHA256SUMS").read_bytes()
    else:
        raise SystemExit("Expected --check or no arguments")
    check_public(repo, tag, manifest)
    print(f"Verified {tag} public downloads")
