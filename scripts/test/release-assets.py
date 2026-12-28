import hashlib
import importlib.util
import json
import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("assets", Path(__file__).parents[1] / "release/assets.py")
assets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(assets)


class ReleaseVersionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git("init", "-q")
        self.git("config", "user.email", "release@example.com")
        self.git("config", "user.name", "Release test")
        self.plist = self.root / "apps/desktop/macos/Info.plist"
        self.plist.parent.mkdir(parents=True)
        package = json.dumps({"version": "0.2.0"})
        (self.root / "package.json").write_text(package)
        tauri = self.root / "apps/desktop/tauri/tauri.conf.json"
        tauri.parent.mkdir()
        tauri.write_text(package)
        self.tag("0.1.0")

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)

    def tag(self, tag):
        self.git("add", ".")
        self.git("-c", "commit.gpgsign=false", "commit", "-qm", tag)
        self.git("-c", "tag.gpgsign=false", "tag", tag)

    def write_version(self, version, build):
        self.plist.write_bytes(plistlib.dumps({"CFBundleShortVersionString": version, "CFBundleVersion": build}))

    def check(self, scope="full", tag="v0.2.0"):
        script = Path(__file__).resolve().parents[1] / "release/version.py"
        return subprocess.run(["python3", str(script), tag, scope], cwd=self.root, text=True, capture_output=True)

    def test_mac_build_increases_across_tags_and_permits_reruns(self):
        self.write_version("0.1.1", "7")
        self.tag("v0.1.1")
        self.write_version("0.2.0", "7")
        self.assertIn("must exceed", self.check().stderr)
        self.assertEqual(self.check("core").returncode, 0)
        self.write_version("0.2.0", "8")
        self.tag("v0.2.0")
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_first_desktop_build_and_invalid_versions(self):
        self.write_version("0.2.0", "1")
        self.assertEqual(self.check().returncode, 0)
        self.assertIn("package.json", self.check(tag="v0.2.1").stderr)
        self.write_version("0.2.1", "2")
        self.assertIn("Info.plist", self.check().stderr)
        self.write_version("0.2.0", "0")
        self.assertIn("CFBundleVersion", self.check().stderr)


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "artifacts"
        self.source.mkdir()
        self.output = Path(temp.name) / "assets"
        (self.source / "container.gz").write_bytes(b"image")
        for name in assets.CORE:
            (self.source / name).write_text(name)

    def test_full_has_distinct_mac_and_windows_drive_archives(self):
        for name in assets.DESKTOP:
            (self.source / name).write_text(name)
        assets.stage(self.source, self.output, "full")
        sums = (self.output / "SHA256SUMS").read_text().splitlines()
        self.assertEqual(len(sums), 9)
        for name in ["Classy-Editor-Linux-x86_64.deb", "Classy-Editor-Windows-x86_64.exe", "Classy-Editor-macOS-arm64.zip"]:
            self.assertTrue((self.output / name).is_file())
        for line in sums:
            digest, name = line.split("  ")
            self.assertNotIn(" ", name)
            self.assertEqual(hashlib.sha256((self.output / name).read_bytes()).hexdigest(), digest)
        self.assertEqual((self.output / "Classy-Drive-Windows-x86_64.zip").read_text(), "Classy Drive-Windows.zip")
        self.assertEqual((self.output / "Classy-Drive-macOS-arm64.zip").read_text(), f"Classy Drive-{assets.MAC}")

    def test_local_draft_matches_tag_builds_and_signed_archive_hashes(self):
        for name in assets.DESKTOP:
            (self.source / name).write_text(name)
        draft = self.source.parent / "draft"
        assets.stage(self.source, draft, "full")

        def check(label):
            source = self.source.parent / (label + "-ci")
            source.mkdir()
            for file in self.source.iterdir():
                if not file.name.endswith(assets.MAC):
                    (source / file.name).write_bytes(file.read_bytes())
            assets.verify_draft(source, self.source.parent / label, draft)

        check("matching")
        (self.source / "Classy Drive-Windows.zip").write_text("different build")
        with self.assertRaisesRegex(ValueError, "Draft differs"):
            check("mismatched")
        (self.source / "Classy Drive-Windows.zip").write_text("Classy Drive-Windows.zip")
        (draft / "Classy-Drive-macOS-arm64.zip").write_text("changed archive")
        with self.assertRaisesRegex(ValueError, "SHA256SUMS"):
            check("changed")
        (draft / "Classy-Drive-macOS-arm64.zip").unlink()
        with self.assertRaisesRegex(ValueError, "Missing signed archive"):
            check("missing")

    def test_core_excludes_desktop_and_container(self):
        assets.stage(self.source, self.output, "core")
        self.assertEqual({f.name for f in self.output.iterdir()}, set(assets.CORE) | {"SHA256SUMS"})

    def test_rejects_missing_extra_empty_and_unknown_scope(self):
        with self.assertRaisesRegex(ValueError, "Missing"):
            assets.stage(self.source, self.output, "full")
        with self.assertRaisesRegex(ValueError, "Expected"):
            assets.stage(self.source, self.output, "typo")
        other = self.source / "Classy Drive-unsigned.zip"
        other.write_bytes(b"wrong build")
        with self.assertRaisesRegex(ValueError, "unexpected"):
            assets.stage(self.source, self.output, "core")
        other.unlink()
        (self.source / "container.gz").write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "empty"):
            assets.stage(self.source, self.output, "core")
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
