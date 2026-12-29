"""Exercise the release handoff without uploading files or using Apple credentials."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/release"))
import prepare
import publish
import verified


class ReleaseFlow(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)
        self.enterContext(patch.dict(os.environ, GITHUB_REPOSITORY="owner/classy"))

    def test_requires_successful_same_repo_main_push_with_matching_artifacts(self):
        repo = {"full_name": "owner/classy"}
        run = dict(repository=repo, head_repository=repo, path=".github/workflows/verify.yml", event="push",
                   status="completed", conclusion="success", head_branch="main", head_sha="abc")
        jobs = {"jobs": [{"name": name, "conclusion": "success"} for name in verified.JOBS]}
        artifacts = {"artifacts": [dict(name=n, expired=False, workflow_run={"head_sha": "abc"}) for n in verified.BUNDLES]}

        def check(**change):
            with patch.object(verified, "api", side_effect=[run | change, jobs, artifacts]):
                return verified.verified_run("7", "abc")

        self.assertEqual(set(check()), verified.BUNDLES)
        for change in [dict(head_sha="def"), dict(event="pull_request"), dict(head_branch="dev"),
                       dict(head_repository={"full_name": "fork/classy"}), dict(conclusion="failure"),
                       dict(path=".github/workflows/release.yml")]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                check(**change)
        artifacts["artifacts"][0]["expired"] = True
        with self.assertRaisesRegex(ValueError, "expired"):
            check()
        jobs["jobs"][0]["conclusion"] = "skipped"
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            check()

    def test_artifact_digest_and_names_are_checked_before_use(self):
        metadata = dict(id=1, name="test", digest="wrong")
        for name in ("../outside", "file"):
            with zipfile.ZipFile("input.zip", "w") as archive:
                archive.writestr(name, "test")
            with patch.object(verified.subprocess, "run", side_effect=lambda *a, stdout, **kw: stdout.write(Path("input.zip").read_bytes())):
                with self.assertRaisesRegex(ValueError, "Digest"):
                    verified.extract(metadata, self.root)
                metadata["digest"] = "sha256:" + verified.digest(Path("input.zip"))
                if name == "file":
                    cache = self.root / "cache"
                    cache.mkdir()
                    verified.extract(metadata, self.root, cache)
                    Path("file").unlink()
                    with patch.object(verified.subprocess, "run", side_effect=AssertionError("redownloaded")):
                        verified.extract(metadata, self.root, cache)
                    self.assertEqual(Path("file").read_text(), "test")
                else:
                    with self.assertRaisesRegex(ValueError, "flat"):
                        verified.extract(metadata, self.root)

    def test_tag_pins_run_and_manifest_and_blocks_draft_changes(self):
        def git(*args):
            return verified.read("git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                                 "-c", "commit.gpgsign=false", *args)

        git("init", "-q")
        git("commit", "-qm", "release", "--allow-empty")
        sha = git("rev-parse", "HEAD")
        files = Path("assets")
        files.mkdir()
        sums = files / "SHA256SUMS"
        sums.write_text("manifest")
        checksum = verified.digest(sums)
        tag = "v1.2.3"
        git("tag", "-a", tag, "-m", verified.tag_message("123", checksum, "sha256:" + checksum))
        self.assertEqual(verified.from_tag(tag, sha), ("123", checksum, "sha256:" + checksum))
        with self.assertRaisesRegex(ValueError, "revision"):
            verified.from_tag(tag, "def")
        draft = dict(tagName=tag, isDraft=True, assets=[dict(name="SHA256SUMS", digest="sha256:" + checksum)])
        with patch.object(publish, "api", return_value={"sha": sha}), patch.object(publish, "read") as gh:
            gh.side_effect = [json.dumps(draft), "v1.2.2", "published"]
            publish.publish(tag, sha, files)
            gh.assert_called_with("gh", "release", "edit", tag, "--draft=false", "--latest")
            gh.side_effect = [json.dumps(draft), "v1.2.4"]
            with self.assertRaisesRegex(ValueError, "newer"):
                publish.publish(tag, sha, files)
            draft["assets"][0]["digest"] = "changed"
            gh.side_effect = [json.dumps(draft)]
            with self.assertRaisesRegex(ValueError, "assets changed"):
                publish.publish(tag, sha, files)
            sums.write_text("replacement")
            with self.assertRaisesRegex(ValueError, "manifest changed"):
                publish.publish(tag, sha, files)

    def test_retry_only_uploads_missing_files_and_never_overwrites(self):
        tag = "v1.2.3"
        for file in ("one", "two"):
            Path(file).write_text(file)
        assets = [dict(name=f, digest="sha256:" + verified.digest(Path(f))) for f in ("one", "two")]
        draft = dict(tagName=tag, isDraft=True, assets=assets)
        with patch.object(prepare, "api", return_value=[{"tag_name": tag}]), patch.object(prepare, "read") as gh, patch.object(prepare, "run") as run:
            gh.side_effect = [json.dumps(draft | {"assets": assets[:1]}), json.dumps(draft)]
            prepare.upload_draft(tag, self.root)
            run.assert_called_once_with("gh", "release", "upload", tag, self.root / "two")
            Path("two").write_text("changed")
            gh.side_effect = [json.dumps(draft)]
            with self.assertRaisesRegex(ValueError, "changed assets"):
                prepare.upload_draft(tag, self.root)
            self.assertEqual(run.call_count, 1)

    def test_push_retries_only_registry_failure_and_stops_at_three(self):
        for name, script in [("sleep", "exit 0"), ("docker", """
if [ "$1" = push ]; then
  echo push >> calls
  [ "$(wc -l <calls)" -ge "$SUCCESS" ]
else
  [ "$1" = buildx ]
fi""")]:
            path = self.root / name
            path.write_text("#!/bin/sh\n" + script)
            path.chmod(0o755)
        for success, status, count in [(1, 0, 1), (2, 0, 2), (4, 1, 3)]:
            Path("calls").write_text("")
            result = subprocess.run(["bash", ROOT / "scripts/release/push-image.sh", "test:1"],
                                    env=dict(os.environ, SUCCESS=str(success), PATH=f"{self.root}:/usr/bin:/bin"))
            self.assertEqual(result.returncode, status)
            self.assertEqual(len(Path("calls").read_text().splitlines()), count)


if __name__ == "__main__":
    unittest.main()
