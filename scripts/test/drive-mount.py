"""Exercise two real supervised Linux FUSE mounts with a disposable local server."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

reads = set()
listings = {}
items = ['a', 'b']
saved = {}
confirmed = set()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        owner = self.headers.get('Authorization', '').removeprefix('Bearer ')
        if self.path.startswith('/api/sync/tree'):
            data = {'handle': owner, 'scope': 'tree:' + owner + ':', 'directories': [{'id': None, 'parents': []}], 'media': [],
                    'files': [{'id': item, 'name': item + '.md', 'size': 3, 'updated': '1', 'parents': []}
                              for item in items]}
            listings[owner] = listings.get(owner, 0) + 1
        elif self.path.startswith('/api/sync/files/'):
            item = self.path.split('/')[4]
            reads.add((owner, item))
            rev = 2 if item in saved else 1
            data = {'rev': rev, 'updated': str(rev), 'path': item + '.md',
                    'deleted': False, 'text': saved.get(item, 'one')}
        else:
            self.send_error(404)
            return
        self.reply(data)
        if '/history/2' in self.path:
            confirmed.add(item)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/api/sync/tree/notes?recover=1':
            assert body['path'] == 'saved.md' and body['parent'] is None and body['text'] == ''
            self.reply({'id': 'saved', 'updated': '1', 'size': 0, 'hash': hashlib.sha256(b'').hexdigest()})
        elif self.path in ('/api/sync/files/saved/operations', '/api/sync/files/a/operations'):
            assert body['base'] == 1 and body['action'] == 'edit'
            saved[self.path.split('/')[4]] = body['text']
            self.reply({'rev': 2})
        else:
            self.send_error(404)

    def reply(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def wait(check):
    for _ in range(150):
        if check():
            return
        time.sleep(.1)
    raise AssertionError((listings, reads))


def command(process, value):
    process.stdin.write(value + '\n')
    process.stdin.flush()


def stop(process):
    if not process.stdin.closed:
        process.stdin.close()
    assert process.wait(timeout=30) == 0


def test(binary, home, server):
    url = 'http://127.0.0.1:%d/api/sync' % server.server_port
    processes = {}

    def mount(name):
        folder = home / name
        with (home / (name + '.log')).open('w') as output:
            process = subprocess.Popen(
                [binary, str(folder), '--drive'], stdin=subprocess.PIPE, stdout=output, text=True,
                env={'PATH': os.environ['PATH'], 'HOME': str(home),
                     'CLASSY_TREE_URL': url, 'CLASSY_SUPERVISED': '1'},
            )
        processes[name] = process
        command(process, name)
        wait(lambda: folder.is_mount() or process.poll() is not None)
        assert folder.is_mount()
        return process

    try:
        for name in ('first', 'second'):
            folder = home / name
            folder.mkdir(mode=0o700)
            mount(name)
            assert {p.name for p in folder.iterdir()} == {'a.md', 'b.md'}
        assert not reads
        assert (home / 'first/a.md').read_text() == 'one'
        assert reads == {('first', 'a')}
        first = processes['first']
        command(first, 'offline')
        wait(lambda: ('first', 'b') in reads)
        assert reads == {('first', 'a'), ('first', 'b')}
        count = listings['first']
        items.append('c')
        command(first, 'onDemand')
        wait(lambda: listings['first'] > count and (home / 'first/c.md').exists())
        assert ('first', 'c') not in reads
        assert not (home / '.classy-drive/active').exists()
        stop(first)
        del processes['first']
        assert not (home / 'first').is_mount()
        assert (home / 'second/a.md').read_text() == 'one'
        assert ('second', 'b') not in reads
        server.shutdown()
        server.server_close()
        first = mount('first')
        status = home / 'first.log'
        wait(lambda: 'Drive offline' in status.read_text())
        assert (home / 'first/b.md').read_text() == 'one'
        with ThreadingHTTPServer(server.server_address, Handler) as restored:
            threading.Thread(target=restored.serve_forever, daemon=True).start()
            try:
                command(first, 'retry')
                wait(lambda: 'Drive connected' in status.read_text())
                assert (home / 'first/c.md').read_text() == 'one'
                for entry in ('saved', 'a'):
                    temporary = home / 'first' / f'.{entry}.md.tmp'
                    target = home / 'first' / f'{entry}.md'
                    temporary.write_text('new note')
                    temporary.replace(target)
                    assert target.read_text() == 'new note'
                    wait(lambda: entry in confirmed)
                    assert saved[entry] == 'new note'
            finally:
                restored.shutdown()
        print('Independent mounts, lazy reads, offline recovery, atomic creation and replacement passed')
    finally:
        for process in processes.values():
            stop(process)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as root, ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            test(sys.argv[1], Path(root), server)
        finally:
            server.shutdown()
