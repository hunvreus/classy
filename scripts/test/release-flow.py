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
import retry_macos
import signer
import verified


class MacRunnerRecovery(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": "owner/classy"}
        self.enterContext(patch.dict(os.environ, GITHUB_REPOSITORY=repo["full_name"]))
        self.run_info = dict(id=42, repository=repo, head_repository=repo, path=".github/workflows/verify.yml",
                             event="push", head_branch="main", head_sha="abc", run_attempt=1,
                             status="completed", conclusion="failure")
        self.jobs = [dict(name=name, head_sha="abc", run_id=42, run_attempt=1, status="completed",
                          conclusion="success") for name in sorted(verified.JOBS)]
        self.mac = next(job for job in self.jobs if job["name"] == "macos")
        self.mac.update(id=73, conclusion="cancelled", steps=[], runner_id=0, runner_name="", labels=["macos-15"])
        self.annotations = [
            dict(annotation_level="failure", message="The job was not acquired by Runner of type hosted even after multiple attempts"),
            dict(annotation_level="notice", message="Due to capacity constraints, jobs may experience longer queue times."),
        ]
        self.responses = {
            "actions/runs/42": self.run_info,
            "actions/runs/42/jobs?filter=latest": dict(total_count=len(self.jobs), jobs=self.jobs),
            "check-runs/73/annotations?per_page=100": self.annotations,
            "git/ref/heads/main": {"object": {"sha": "abc"}},
        }
        self.enterContext(patch.object(retry_macos, "api", side_effect=self.responses.__getitem__))
        self.post = self.enterContext(patch.object(retry_macos.subprocess, "run"))

    def test_retries_only_the_unassigned_mac_job_and_stops_at_five_attempts(self):
        for attempt in range(1, 7):
            self.run_info["run_attempt"] = attempt
            for job in self.jobs:
                job["run_attempt"] = attempt
            self.post.reset_mock()
            retry_macos.retry(42, attempt, "abc")
            if attempt < 5:
                self.post.assert_called_once_with("gh api --method POST repos/owner/classy/actions/jobs/73/rerun".split(),
                                                  check=True, timeout=30)
            else:
                self.post.assert_not_called()

    def test_never_retries_other_runs_or_stale_events(self):
        for change in [dict(id=9), dict(head_sha="old"), dict(head_branch="topic"), dict(event="pull_request"),
                       dict(head_repository={"full_name": "fork/classy"}), dict(path=".github/workflows/release.yml"),
                       dict(status="queued"), dict(conclusion="cancelled"), dict(run_attempt=2)]:
            with self.subTest(change=change), patch.dict(self.run_info, change):
                retry_macos.retry(42, 1, "abc")
                self.post.assert_not_called()
        self.responses["git/ref/heads/main"]["object"]["sha"] = "new"
        retry_macos.retry(42, 1, "abc")
        self.post.assert_not_called()

    def test_does_not_repeat_a_post_after_losing_the_response(self):
        self.post.side_effect = subprocess.TimeoutExpired("gh", 30)
        with self.assertRaises(subprocess.TimeoutExpired):
            retry_macos.retry(42, 1, "abc")
        self.post.assert_called_once()

    def test_requires_complete_checks_and_an_explicit_capacity_failure(self):
        other = next(job for job in self.jobs if job != self.mac)
        for job, change in [(self.mac, dict(conclusion="failure")), (self.mac, dict(steps=[{"number": 1}])),
                            (self.mac, dict(runner_id=1)), (self.mac, dict(runner_name="assigned")),
                            (self.mac, dict(labels=["self-hosted"])), (self.mac, dict(run_attempt=2)),
                            (other, dict(conclusion="failure")), (other, dict(name="unknown")),
                            (other, dict(status="in_progress")), (other, dict(head_sha="old")),
                            (other, dict(run_id=99)),
                            (self.responses["actions/runs/42/jobs?filter=latest"], dict(total_count=8))]:
            with self.subTest(change=change), patch.dict(job, change):
                retry_macos.retry(42, 1, "abc")
                self.post.assert_not_called()
        manual = dict(annotation_level="failure", message="Cancelled by a maintainer")
        full_page = self.annotations + self.annotations[1:] * 98
        for annotations in [[], [manual], self.annotations[1:], self.annotations + [manual], full_page]:
            self.responses["check-runs/73/annotations?per_page=100"] = annotations
            retry_macos.retry(42, 1, "abc")
            self.post.assert_not_called()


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
        items = [dict(id=i, name=n, expired=False, workflow_run={"head_sha": "abc"})
                 for i, n in enumerate(sorted(verified.BUNDLES), 1)]
        artifacts = {"artifacts": items}

        def check(**change):
            with patch.object(verified, "api", side_effect=[run | change, jobs, artifacts]):
                return verified.verified_run("7", "abc")

        self.assertEqual(set(check()), verified.BUNDLES)
        # An earlier attempt can still be listed, in either order.
        old = [a | {"expired": True} for a in items]
        latest = [a | {"id": a["id"] + 10} for a in items]
        for previous in (items, old):
            for entries in (previous + latest, latest + previous):
                artifacts["artifacts"] = entries
                self.assertEqual(check(), {a["name"]: a for a in latest})
        artifacts["artifacts"] = items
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
        git("tag", "v1.2.2")
        with self.assertRaisesRegex(ValueError, "annotated"):
            verified.from_tag("v1.2.2", sha)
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

    def test_signing_retries_local_errors_but_never_resubmits_an_uncertain_upload(self):
        bundle = signer.PRODUCTS["Editor"]
        creds = ("identity", "team", {bundle: "app", bundle + ".drive": "extension"})
        folder = self.root / "cache"
        archive = folder / "Classy Editor.xcarchive"
        def sign():
            signer.sign(Path("input.zip"), "Editor", folder, creds)

        with patch.object(signer, "check_bundle", return_value=signer.INFO), patch.object(signer, "run") as run:
            run.side_effect = [None, RuntimeError("failed to sign")]
            with self.assertRaisesRegex(RuntimeError, "failed to sign"):
                sign()
            self.assertFalse(archive.exists())
            run.side_effect = [None, None, RuntimeError("lost connection")]
            with self.assertRaisesRegex(RuntimeError, "lost connection"):
                sign()
            self.assertTrue(archive.exists())
            self.assertEqual(run.call_args.args[:2], ("xcodebuild", "-exportArchive"))
            with self.assertRaisesRegex(SystemExit, "Unconfirmed submission"):
                sign()

    def test_notarization_waits_for_processing_and_stops_on_rejection(self):
        def export():
            signer.export_notarized(self.root / "Editor.xcarchive", self.root / "stapled")

        pending = subprocess.CalledProcessError(1, "xcodebuild", output="Notarization is still in progress")
        rejected = subprocess.CalledProcessError(1, "xcodebuild", output="Notarization was rejected")
        with patch.object(signer, "run", side_effect=[pending, None, rejected]) as run, patch("time.sleep") as wait:
            export()
            self.assertEqual(run.call_count, 2)
            wait.assert_called_once()
            with self.assertRaises(subprocess.CalledProcessError):
                export()
            self.assertEqual(run.call_count, 3)

    def test_push_retries_only_registry_failure_and_stops_at_three(self):
        for name, script in [("sleep", "exit 0"), ("docker", """
if [ "$1" = push ]; then
  echo push >> calls
  [ "$(wc -l <calls)" -ge "$SUCCESS" ]
else
  [ "$1" = buildx ] && echo inspect >> inspections
  [ "$(wc -l <inspections)" -ge "$READABLE" ]
fi""")]:
            path = self.root / name
            path.write_text("#!/bin/sh\n" + script)
            path.chmod(0o755)
        for success, readable, status, count in [(1, 1, 0, 1), (2, 1, 0, 2), (4, 1, 1, 3),
                                                  (1, 2, 0, 1), (1, 4, 1, 1)]:
            Path("calls").write_text("")
            Path("inspections").write_text("")
            result = subprocess.run(["bash", ROOT / "scripts/release/push-image.sh", "test:1"],
                                    env=dict(os.environ, SUCCESS=str(success), READABLE=str(readable),
                                             PATH=f"{self.root}:/usr/bin:/bin"))
            self.assertEqual(result.returncode, status)
            self.assertEqual(len(Path("calls").read_text().splitlines()), count)
            self.assertEqual(len(Path("inspections").read_text().splitlines()), 0 if success > 3 else min(readable, 3))


if __name__ == "__main__":
    unittest.main()
