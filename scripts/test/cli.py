"""Check CLI argument and secret isolation without mounting the host filesystem."""
import os
import sys
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory


with TemporaryDirectory() as directory:
    root = Path(directory)
    (root / 'bin').mkdir()
    command = shutil.copy('bin/classy', root / 'bin')
    release = root / 'target' / 'release'
    release.mkdir(parents=True)
    binary = release / 'classy-sync'
    binary.write_text("""#!/usr/bin/env python3
import os
from pathlib import Path
import sys

values = {k:v for k,v in os.environ.items() if k.startswith('CLASSY_')}
expected = dict(CLASSY_TREE_URL='https://classy.test/api/sync', CLASSY_PUBLISH_ATTACHMENTS='1')
assert sys.stdin.read() == 'write\\n'
assert 'write' not in sys.argv
folder = Path(sys.argv[1])
if folder.name == 'publish': expected['CLASSY_PUBLISH'] = str(folder / 'New.md')
if folder.name == 'resolve': expected['CLASSY_RESOLVE'] = '123:4'
if folder.name == 'restore': expected['CLASSY_RESTORE'] = '456:7'
assert values == expected
assert sys.argv[2:] == {
    'publish': [], 'restore': [], 'resolve': [],
    'offline': ['--watch'], 'lazy': ['--drive'], 'pinned': ['--drive', '--offline']
}[Path(sys.argv[1]).name]
assert Path(sys.argv[1]).is_absolute()
""")
    binary.chmod(0o700)
    env = dict(os.environ, CLASSY_URL='https://classy.test', CLASSY_API_KEY='read', CLASSY_SYNC_TOKEN='write')
    subprocess.run([command, 'sync', 'offline', '--watch'], check=True, env=env)
    if sys.platform.startswith('linux'):
        subprocess.run([command, 'drive', root / 'lazy'], check=True, env=env)
        subprocess.run([command, 'drive', root / 'pinned', '--offline'], check=True, env=env)
        assert (root / 'lazy').stat().st_mode & 0o777 == 0o700
    else:
        assert subprocess.run([command,'drive',root/'lazy'],env=env,capture_output=True).returncode==2
    for layout in ('standalone', 'Contents/Resources'):
        location = root / layout
        location.mkdir(parents=True)
        launcher = shutil.copy(command, location)
        helper = location.parent / 'MacOS' if location.name == 'Resources' else location
        helper.mkdir(exist_ok=True)
        shutil.copy(binary, helper)
        subprocess.run([launcher, 'sync', 'offline', '--watch'], check=True, env=env)
    for action, value in [('restore','456:7'), ('resolve','123:4'), ('publish',str(root/'publish/New.md'))]:
        folder = root / action
        folder.mkdir()
        (folder/'New.md').write_text('New')
        subprocess.run([command, 'sync', folder, '--'+action, value], check=True, env=env)
        assert subprocess.run([command,'sync',folder,'--watch','--'+action,value],env=env,capture_output=True).returncode == 2
    assert subprocess.run([command,'sync',root/'restore','--publish',root/'publish/New.md'],env=env,capture_output=True).returncode == 2
    for origin in ('https://classy.test:invalid','https://classy.test:0','https://bad host','http://classy.test', 'https://name@example.test', 'https://example.test/path'):
        result = subprocess.run([command, '--server', origin, 'sync', 'notes'], capture_output=True, env=env)
        assert result.returncode == 2
    print('CLI passed origin, argument and credential isolation checks')
