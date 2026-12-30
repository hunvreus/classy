"""Bind local signing and publication to one successful default-branch push."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

JOBS = {"verify", "container", "macos", "linux-editor", "windows"}
BUNDLES = {"release-linux", "release-linux-editor", "release-unix", "release-windows",
           "release-image", "mac-signing-input"}


def read(*args):
    return subprocess.check_output(args, text=True).strip()


def api(path):
    return json.loads(read("gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"))


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def completed_verify_push(run, commit):
    repo = os.environ["GITHUB_REPOSITORY"]
    return (run["head_sha"] == commit and run["head_branch"] == "main" and run["event"] == "push"
            and run["repository"]["full_name"] == repo == run["head_repository"]["full_name"]
            and run["path"] == ".github/workflows/verify.yml" and run["status"] == "completed")


def verified_run(number, commit):
    prefix = f"actions/runs/{number}"
    run = api(prefix)
    if not completed_verify_push(run, commit) or run["conclusion"] != "success":
        raise ValueError("Expected a successful Verify push on main at this exact commit")
    jobs = api(prefix + "/jobs")["jobs"]
    if {job["name"] for job in jobs if job["conclusion"] == "success"} != JOBS:
        raise ValueError("Incomplete Verify jobs")
    # Reruns can retain previous attempts. Select the latest live upload of
    # each package on this exact commit, independent of the API's sort order.
    uploads = api(prefix + "/artifacts?per_page=100")
    items = uploads["artifacts"]
    if uploads.get("total_count", len(items)) != len(items):
        raise ValueError("Incomplete Verify artifact inventory")
    bundles = {a["name"]: a for a in sorted(items, key=lambda a: a["id"])
               if not a["expired"] and a["workflow_run"]["head_sha"] == commit}
    if set(bundles) != BUNDLES:
        raise ValueError("Missing or expired packages. Re-run Verify on the exact main commit")
    return bundles


def extract(artifact, folder, cache=None):
    url = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/artifacts/{artifact['id']}/zip"
    expected = artifact["digest"]
    with tempfile.TemporaryDirectory(dir=cache) as work:
        path = (cache or Path(work)) / f"{artifact['id']}.zip"
        if not path.exists() or "sha256:" + digest(path) != expected:
            print(f"Downloading {artifact['name']}", flush=True)
            fresh = Path(work) / "download"
            with fresh.open("xb") as file:
                subprocess.run(["gh", "api", url], stdout=file, check=True, timeout=600)
            if "sha256:" + digest(fresh) != expected:
                raise ValueError(f"Digest mismatch for {artifact['name']}")
            fresh.replace(path)
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                if Path(item.filename).name != item.filename or item.filename in (".", ".."):
                    raise ValueError("Expected flat release packages")
                with archive.open(item) as src, (folder / item.filename).open("xb") as dst:
                    shutil.copyfileobj(src, dst)


def tag_message(number, checksum, image):
    return f"Classy Verify run {number}\n\nSHA256SUMS {checksum}\nImage {image}"


def from_tag(tag, commit):
    ref = "refs/tags/" + tag
    if read("git", "cat-file", "-t", ref) != "tag":
        raise ValueError("Expected an annotated release tag")
    if read("git", "rev-parse", ref + "^{commit}") != commit:
        raise ValueError("Tag does not match the checked-out revision")
    message = read("git", "for-each-ref", "--format=%(contents:subject)%0a%(contents:body)", ref)
    match = re.fullmatch(r"Classy Verify run ([1-9][0-9]*)\s+SHA256SUMS ([0-9a-f]{64})\nImage (sha256:[0-9a-f]{64})", message)
    if not match:
        raise ValueError("Use pnpm release:prepare for local signing")
    return match.groups()


if __name__ == "__main__":
    tag, commit = os.environ["GITHUB_REF_NAME"], os.environ["GITHUB_SHA"]
    number, checksum, image = from_tag(tag, commit)
    artifacts = verified_run(number, commit)
    if artifacts["release-image"]["digest"] != image:
        raise ValueError("The container artifact changed since tagging")
    if sys.argv[1:] == ["download"]:
        target = Path("artifacts")
        target.mkdir()
        for name in sorted(BUNDLES - {"mac-signing-input"}):
            extract(artifacts[name], target)
        if digest(Path("draft/SHA256SUMS")) != checksum:
            raise ValueError("Draft manifest differs from the signed package set approved by the tag")
    else:
        print(f"Reusing verified run {number} for {commit}")
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            print(f"[Verify run {number}](https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{number}) "
                  f"for `{commit}`\n\nSHA256SUMS `{checksum}`", file=summary)
