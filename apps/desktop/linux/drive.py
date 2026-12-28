#!/usr/bin/env python3
"""Manage the Classy Drive user service. Only the tray command needs a desktop."""
import argparse
import errno
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

ROOT = Path.home() / '.config/classy-drive'
DEVICE = ROOT / 'device'
MODE = ROOT / 'offline'
FOLDER = Path.home() / 'Classy'
UNIT = 'classy-drive.service'
TOKEN = re.compile(r'clsy_sync_[A-Za-z0-9_-]{43}')


def origin(value):
    if any(c.isspace() or ord(c) < 32 for c in value):
        raise ValueError('Invalid server address.')
    url = urlsplit(value)
    local = url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1')
    if (not local and url.scheme != 'https') or not url.hostname or url.username is not None or url.path not in ('', '/') or url.query or url.fragment or '\\' in value:
        raise ValueError('Use an HTTPS server origin or localhost.')
    if url.port == 0:
        raise ValueError('Invalid port.')
    return url.scheme + '://' + url.netloc


def service(*args, check=True):
    return subprocess.run(['systemctl', '--user', *args, UNIT], check=check, timeout=90)


def register(server, token):
    server = origin(server)
    if not TOKEN.fullmatch(token):
        raise ValueError('Enter a device token from Settings → Connections → Synced devices.')
    if FOLDER.is_symlink() or (FOLDER.exists() and any(FOLDER.iterdir())):
        raise ValueError('Choose an empty ~/Classy directory before setup.')
    if FOLDER.exists() and (FOLDER.stat().st_uid != os.getuid() or FOLDER.stat().st_mode & 0o077):
        raise ValueError('Use a private ~/Classy directory with permissions 0700.')
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Bind the origin and token together. Never overwrite another registration.
    with tempfile.NamedTemporaryFile(dir=ROOT, mode='w', delete=False) as f:
        try:
            json.dump([server, token], f)
            f.flush()
            try:
                os.link(f.name, DEVICE)
            except FileExistsError:
                raise ValueError('Already configured. Resume Drive or disconnect first.') from None
        finally:
            os.unlink(f.name)


def run():
    path = Path(os.environ['CREDENTIALS_DIRECTORY']) / 'device'
    server, token = json.loads(path.read_text())
    FOLDER.mkdir(mode=0o700, exist_ok=True)
    if FOLDER.is_symlink() or not TOKEN.fullmatch(token):
        raise ValueError('Invalid Drive configuration.')
    binary = Path(__file__).resolve().with_name('classy-sync')
    args = [str(binary), str(FOLDER), '--drive']
    if MODE.exists():
        args.append('--offline')
    env = {k: v for k, v in os.environ.items() if not k.startswith('CLASSY_')}
    env.pop('CREDENTIALS_DIRECTORY', None)
    env['CLASSY_TREE_URL'] = origin(server) + '/api/sync'
    reader, writer = os.pipe()
    with os.fdopen(writer, 'w') as pipe:
        pipe.write(token + '\n')
    if reader == 0:
        os.set_inheritable(0, True)
    else:
        os.dup2(reader, 0)
        os.close(reader)
    os.execve(binary, args, env)


def mounted(own_only=False):
    # Never stat a possibly stalled FUSE filesystem from a tray callback.
    target = str(FOLDER.parent.resolve() / FOLDER.name).replace('\\', r'\134').replace(' ', r'\040').replace('\t', r'\011').replace('\n', r'\012')
    with open('/proc/self/mountinfo') as mounts:
        for row in mounts:
            if row.split()[4] == target:
                return not own_only or row.split(' - ', 1)[1].split()[:2] == ['fuse', 'classy-drive']
    return False


def cleanup():
    if not mounted(own_only=True):
        return
    try:
        FOLDER.stat()
    except OSError as error:
        if error.errno != errno.ENOTCONN:
            raise
        subprocess.run(['fusermount3', '-uz', str(FOLDER)], check=True, timeout=10)


def active_cache():
    base = Path.home() / '.classy-drive'
    key = (base / 'active').read_text()
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Invalid Drive cache.')
    return base / key


def issues(details=False):
    result = {}
    try:
        cache = active_cache()
        for entry in cache.iterdir():
            if entry.name.startswith('new-'):
                folder, report = entry, entry / 'issue.json'
            elif entry.name.startswith(('issue-note-', 'issue-asset-')) and entry.suffix == '.json':
                folder, report = cache / entry.stem.removeprefix('issue-'), entry
            else:
                continue
            try:
                issue = json.loads(report.read_text())
                path = Path(issue['path'])
                if path.parent == folder / 'data' and path.is_file():
                    result[path] = issue.get('detail', issue['reason']) if details else issue['reason']
            except (OSError, ValueError, KeyError):
                continue
    except (OSError, ValueError):
        pass
    return result


def action(command):
    if command == 'disconnect':
        service('disable', '--now')
        if service('is-active', '--quiet', check=False).returncode != 3 or mounted():
            raise RuntimeError('Drive is still active. Close files and stop the service.')
        MODE.unlink(missing_ok=True)
        DEVICE.unlink(missing_ok=True)
        print('Local credentials removed. Revoke the device in Classy → Connections.')
    elif command in ('offline', 'on-demand'):
        if service('is-active', '--quiet', check=False).returncode != 3 or mounted():
            raise RuntimeError('Pause Drive before switching storage modes.')
        if command == 'offline':
            MODE.touch(mode=0o600)
        else:
            MODE.unlink(missing_ok=True)
    elif command == 'resume':
        if not DEVICE.exists():
            raise ValueError('Run classy-drive setup first.')
        service('enable', '--now')
    elif command == 'pause':
        service('disable', '--now')
    elif command == 'retry':
        active_cache().joinpath('retry').touch(mode=0o600)
    elif command == 'status':
        for path, reason in issues(details=True).items():
            print(f'{path} — {reason}')
        return service('status', '--no-pager', check=False).returncode


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['cleanup', 'setup', 'run', 'tray', 'status', 'retry', 'pause', 'resume', 'offline', 'on-demand', 'disconnect'])
    command = parser.parse_args().command
    if command == 'cleanup':
        cleanup()
    elif command == 'run':
        run()
    elif command == 'tray':
        try:
            from tray import start
        except (ImportError, ValueError) as error:
            raise RuntimeError('Install PyGObject, GTK 3 and AyatanaAppIndicator3 for the menu, or run classy-drive setup.') from error
        start()
    elif command == 'disconnect':
        if input('Unsent edits will not sync after reconnecting. Disconnect Drive? [y/N] ').strip().lower() == 'y':
            action(command)
    elif command == 'setup':
        server = origin(input('Classy server URL: ').strip())
        print('Choose Add device in ' + server + '/settings/connections')
        register(server, getpass.getpass('Device token: ').strip())
        action('resume')
    else:
        return action(command)


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error))
