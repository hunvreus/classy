"""Exercise the systemd credential boundary without a desktop or a real mount."""
import errno
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import mock_open, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'apps/desktop/linux'))
import drive

TOKEN = 'clsy_sync_' + 'a' * 43


class DriveTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        root = self.home / '.config/classy-drive'
        overrides = patch.multiple(drive, ROOT=root, DEVICE=root / 'device',
                                   MODE=root / 'offline', FOLDER=self.home / 'Classy')
        overrides.start()
        self.addCleanup(overrides.stop)

    @unittest.skipUnless(sys.platform == 'linux' and Path('/dev/fuse').is_char_device(), 'requires Linux with FUSE')
    def test_upgrade_only_restarts_an_active_service(self):
        package = self.home / "package"
        package.mkdir()
        for name in ('install.sh', 'drive.py', 'tray.py', 'classy-drive.service'):
            shutil.copy(Path(drive.__file__).parent / name, package)
        shutil.copy('/bin/true', package / 'classy-sync')
        shutil.copy('/bin/true', package / 'fusermount3')
        systemctl = package / 'systemctl'
        systemctl.write_text('#!/bin/sh\necho "$@" >> "$HOME/actions"\n')
        systemctl.chmod(0o700)
        env = dict(os.environ, HOME=str(self.home), PATH=f"{package}:/usr/bin:/bin")
        subprocess.run(['bash', 'install.sh'], cwd=package, env=env, check=True, capture_output=True)
        self.assertEqual((self.home / 'actions').read_text().splitlines(), [
            '--user show-environment', '--user daemon-reload', '--user try-restart classy-drive.service',
        ])
        self.assertTrue(os.access(self.home / '.local/bin/classy-drive', os.X_OK))

    def test_issue_is_scoped_to_current_device(self):
        cache = self.home / '.classy-drive'
        active = cache / ('a' * 64)
        pending = active / 'new-upload'
        (pending / 'data').mkdir(parents=True)
        local = pending / 'data/archive.zip'
        local.write_bytes(b'zip')
        (pending / 'issue.json').write_text(json.dumps({'path': str(local), 'reason': 'Unsupported type'}))
        with patch.object(Path, 'home', return_value=self.home):
            (cache / 'active').write_text('a' * 64)
            self.assertEqual(drive.issues(), {local: 'Unsupported type'})
            drive.action('retry')
            self.assertTrue((active / 'retry').exists())
            (cache / 'active').write_text('b' * 64)
            self.assertFalse(drive.issues())

    def test_pairing(self):
        for server in ('http://example.com', 'https://user@example.com', 'https://bad host', 'https://example.com/path'):
            with self.assertRaises(ValueError):
                drive.register(server, TOKEN)
        with self.assertRaises(ValueError):
            drive.register('https://example.com', 'wrong')
        drive.register('https://example.com', TOKEN)
        with self.assertRaises(ValueError):
            drive.register('https://other.example.com', TOKEN)
        self.assertEqual(json.loads(drive.DEVICE.read_text()), ['https://example.com', TOKEN])
        self.assertEqual(drive.DEVICE.stat().st_mode & 0o777, 0o600)

    def test_tray_and_status_report_only_conflicts_in_the_active_device(self):
        cache = self.home / '.classy-drive'
        active = cache / ('a' * 64)
        local = active / 'asset-a/data/A.png'
        local.parent.mkdir(parents=True)
        local.write_bytes(b'mine')
        issue = json.dumps({'path': str(local), 'reason': 'Conflict', 'detail': 'Compare with remote-A.png'})
        (active / 'issue-asset-a.json').write_text(issue)
        (active / 'issue-note-other.json').write_text(issue)
        with patch.object(Path, 'home', return_value=self.home):
            (cache / 'active').write_text('a' * 64)
            self.assertEqual(drive.issues(), {local: 'Conflict'})
            self.assertEqual(drive.issues(details=True), {local: 'Compare with remote-A.png'})
            (active / 'issue-asset-a.json').unlink()
            self.assertFalse(drive.issues())

    @patch.object(subprocess, 'run')
    def test_cleanup_only_dead_drive(self, run):
        target = drive.FOLDER.parent.resolve() / 'Classy'
        for name in ('other', 'classy-drive'):
            entry = f'29 26 0:24 / {target} rw - fuse {name} rw\n'
            with patch('builtins.open', mock_open(read_data=entry)):
                self.assertTrue(drive.mounted())
                self.assertEqual(drive.mounted(own_only=True), name == 'classy-drive')
        with patch.object(drive, 'mounted', return_value=True):
            with patch.object(Path, 'stat'):
                drive.cleanup()
                run.assert_not_called()
            with patch.object(Path, 'stat', side_effect=OSError(errno.ENOTCONN, 'dead')):
                drive.cleanup()
                run.assert_called_once_with(['fusermount3', '-uz', str(drive.FOLDER)], check=True, timeout=10)

    @patch.object(drive, 'mounted')
    @patch.object(drive, 'service')
    def test_service(self, service, mounted):
        drive.register('https://example.com', TOKEN)
        service.return_value.returncode = 3
        mounted.return_value = True
        for command in ('offline', 'disconnect'):
            with self.assertRaises(RuntimeError):
                drive.action(command)
        self.assertTrue(drive.DEVICE.exists())
        mounted.return_value = False
        launcher = shutil.copy(drive.__file__, self.home)
        engine = self.home / 'classy-sync'
        engine.write_text("""#!/usr/bin/env python3
import json, os, sys
token = sys.stdin.read().strip()
assert token and token not in str(os.environ) and token not in str(sys.argv)
assert 'CREDENTIALS_DIRECTORY' not in os.environ and 'CLASSY_SYNC_TOKEN' not in os.environ
print(json.dumps([sys.argv[1:], os.environ['CLASSY_TREE_URL'], token]))
""")
        engine.chmod(0o700)
        for mode in ('offline', 'on-demand'):
            drive.action(mode)
            env = dict(os.environ, HOME=str(self.home), CREDENTIALS_DIRECTORY=str(drive.ROOT), CLASSY_SYNC_TOKEN='stale')
            result = subprocess.check_output([sys.executable, '-S', launcher, 'run'], env=env, timeout=10)
            args = [str(drive.FOLDER), '--drive'] + (['--offline'] if mode == 'offline' else [])
            self.assertEqual(json.loads(result), [args, 'https://example.com/api/sync', TOKEN])
        drive.action('disconnect')
        self.assertFalse(drive.DEVICE.exists())


if __name__ == '__main__':
    unittest.main()
