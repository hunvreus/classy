"""Prepare the verified main commit for one protected GitHub release approval."""

import argparse
import json
import os
import re
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import assets
import signer
import version
from signer import run
from verified import BUNDLES, api, digest, extract, from_tag, read, tag_message, verified_run


def check_target(repo, tag):
    if read("git", "status", "--porcelain") or read("git", "rev-parse", "--is-shallow-repository") != "false":
        raise ValueError("Use a clean, full checkout")
    if read("git", "remote", "get-url", "--push", "--all", "origin") not in (
            f"https://github.com/{repo}.git", f"https://github.com/{repo}", f"git@github.com:{repo}.git"):
        raise ValueError("The origin push URL must match the selected GitHub repository")
    commit = read("git", "rev-parse", "HEAD")
    if api("git/ref/heads/main")["object"]["sha"] != commit:
        raise ValueError("Check out the exact commit on origin/main")
    if api("actions/variables/CLASSY_MAC_SIGNING")["value"] != "local" or api("actions/variables/CLASSY_RELEASE_SCOPE")["value"] != "full":
        raise ValueError("Set CLASSY_MAC_SIGNING=local and CLASSY_RELEASE_SCOPE=full")
    run("git", "fetch", "origin", "--no-tags", "refs/tags/v*:refs/tags/v*")
    version.check(tag, "full")
    run("node", "scripts/release/check-host.mjs")
    return commit


def upload_draft(tag, files):
    expected = {path.name: "sha256:" + digest(path) for path in files.iterdir()}
    drafts = [r for r in api("releases?per_page=100") if r["tag_name"] == tag]
    if not drafts:
        run("gh", "release", "create", tag, "--verify-tag", "--draft", "--generate-notes")
    for attempt in range(2):
        release = json.loads(read("gh", "release", "view", tag, "--json", "isDraft,assets,tagName"))
        if not release["isDraft"] or release["tagName"] != tag:
            raise ValueError("Refusing to change a published or unrelated release")
        current = {a["name"]: a["digest"] for a in release["assets"]}
        if not current.items() <= expected.items():
            raise ValueError("Draft has extra or changed assets. Inspect it before continuing")
        missing = expected.keys() - current.keys()
        if not missing:
            return
        if attempt == 0:
            run("gh", "release", "upload", tag, *(files / name for name in sorted(missing)))
    raise ValueError("Incomplete draft upload")


def prepare(repo, tag, check_only):
    os.environ.update(GITHUB_REPOSITORY=repo, GH_REPO=repo)
    sha = check_target(repo, tag)
    creds = signer.credentials()
    ref = "refs/tags/" + tag
    exists = read("git", "tag", "--list", tag)
    if exists:
        if any(r["tag_name"] == tag and not r["draft"] for r in api("releases?per_page=100")):
            raise ValueError("This release has already been published")
        number, _, _ = from_tag(tag, sha)
    else:
        runs = api(f"actions/workflows/verify.yml/runs?event=push&branch=main&head_sha={sha}")["workflow_runs"]
        if not runs:
            raise ValueError("Push this commit to main and wait for Verify")
        number = str(runs[0]["id"])
        if not check_only and runs[0]["status"] != "completed":
            run("gh", "run", "watch", number, "--exit-status", "--interval", "15")
    bundles = verified_run(number, sha)
    print(f"{repo} {tag} at {sha} using Verify run {number}", flush=True)
    if check_only:
        return
    cache = Path(".output/releases").resolve() / sha / number
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        inputs, packages = Path(tmp) / "mac", Path(tmp) / "artifacts"
        inputs.mkdir()
        packages.mkdir()
        def download(name):
            extract(bundles[name], inputs if name == "mac-signing-input" else packages, cache)

        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(download, sorted(BUNDLES - {"release-image"})))
        for product in signer.PRODUCTS:
            source = inputs / f"Classy {product}.zip"
            signed = signer.sign(source, product, cache / digest(source), creds)
            os.link(signed, packages / f"Classy {product}-{assets.MAC}")
        files = Path(tmp) / "assets"
        assets.stage(packages, files, "full", require_image=False)
        checksum = digest(files / "SHA256SUMS")
        if read("git", "rev-parse", "HEAD") != sha or read("git", "status", "--porcelain"):
            raise ValueError("Checkout changed during signing")
        pins = number, checksum, bundles["release-image"]["digest"]
        if not exists:
            run("git", "tag", "-a", tag, sha, "-m", tag_message(*pins))
        if from_tag(tag, sha) != pins:
            raise ValueError("Existing tag does not match this build. Leave the tag intact")
        run("git", "push", "origin", ref)
        upload_draft(tag, files)
        print(f"Draft verified. Review the notes and approve Release at https://github.com/{repo}/actions/workflows/release.yml")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--repo", default="hunvreus/classy")
    parser.add_argument("--check", action="store_true", help="Stop before signing, pushing or uploading")
    options = parser.parse_args()
    if not re.fullmatch(r"v\d+\.\d+\.\d+", options.tag) or not re.fullmatch(r"[\w.-]+/[\w.-]+", options.repo):
        parser.error("Expected vX.Y.Z and owner/repo")
    os.umask(0o077)
    prepare(options.repo, options.tag, options.check)
