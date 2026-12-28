import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join, resolve } from 'node:path'

// Let the real server commit before interrupting the client. Each invocation
// starts a fresh process and can rely only on disk and the server's receipts.
async function clients(root, origin, token) {
  const binary = resolve('target/debug/classy-sync')
  const provider = process.env.CLASSY_TEST_PROVIDER || binary
  const folder = join(root, 'replica')
  const cache = join(root, 'provider')
  mkdirSync(folder)
  mkdirSync(cache)
  copyFileSync('bin/classy', join(root, 'classy'))
  symlinkSync(binary, join(root, 'classy-sync'))
  let interrupt
  const commits = []
  const server = createServer((input, output) => {
    const headers = { ...input.headers, host: new URL(origin).host, connection: 'close' }
    const upstream = request(origin + input.url, { method: input.method, headers }, response => {
      const path = new URL(input.url, origin)
      if (response.statusCode < 300 && input.method !== 'GET' && !path.searchParams.has('check')) {
        commits.push(input.method + ' ' + path.pathname)
        if (interrupt) {
          response.resume()
          response.on('end', () => {
            interrupt()
            output.destroy()
          })
          return
        }
      }
      output.writeHead(response.statusCode, response.headers)
      response.pipe(output)
    })
    upstream.on('error', () => output.destroy())
    input.pipe(upstream)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const env = { PATH: process.env.PATH, CLASSY_TREE_URL: url + '/api/sync' }
  async function run(executable, args, environment, stdin, failure) {
    const child = spawn(executable, args, { env: environment, timeout: 20000 })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    if (failure) interrupt = () => {
      interrupt = undefined
      if (failure === 'crash') child.kill('SIGKILL')
    }
    const closed = once(child, 'close')
    child.stdin.end(stdin)
    const [status, signal] = await closed
    assert.equal(interrupt, undefined, 'Expected a successful write before interruption. ' + stderr + stdout)
    assert.equal(signal, failure === 'crash' ? 'SIGKILL' : null, stderr)
    return { status, stderr, stdout }
  }
  return {
    folder, commits,
    cli: (args = [], failure) => run('python3', [join(root, 'classy'), 'sync', folder, ...args],
      { PATH: env.PATH, CLASSY_URL: url, CLASSY_SYNC_TOKEN: token }, '', failure),
    discover: () => run(binary, [folder], { ...env, CLASSY_PUBLISH_NEW: '1' }, token),
    async native(command, failure) {
      const result = await run(provider, [cache, '--provider-stream'], env, JSON.stringify({ ...command, token }) + '\n', failure)
      if (failure === 'crash') return
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout)
    },
    close: () => server.close(),
  }
}

export async function verifyRecovery({ root: scratch, origin, req, a, workspace, media, edited }) {
  const root = mkdtempSync(join(scratch, 'recovery-'))
  const path = 'workspaces/' + workspace
  const parent = (await req(a, path + '/folders', {}, 'POST', 201)).id
  const id = (await req(a, path + '/notes', { parentFolderId: parent }, 'POST', 201)).id
  const device = await req(a, 'sync/trees/' + workspace + '/devices', { name: 'Recovery', folder: parent }, 'POST', 201)
  const client = await clients(root, origin, device.token)
  const { folder, commits, cli, discover, native } = client
  try {
    const endpoint = 'sync/files/' + id
    const head = () => req(a, endpoint + '/head')
    async function change(text) {
      const base = (await head()).rev
      await req(a, endpoint + '/operations', { op: 'edit-' + base, action: 'edit', base, text })
      return head()
    }
    const first = await change('# Team\none\ntwo')
    if (process.env.CLASSY_TEST_PROVIDER) {
      // Deliberately repeat the same server IDs under two roots.
      const items = (await native({ layout: 'both', op: 'list' })).items
      assert.deepEqual(items.filter(row => row.parent === 'root').map(row => row.name), ['Design', 'Design (2)'])
      const left = items.find(item => item.id === 'one:' + id)
      const right = items.find(item => item.id === 'two:' + id)
      assert.equal(left.parent, 'one:root')
      assert.ok(left.pinned && !right.pinned)
      const path = join(root, 'from-finder.md')
      assert.equal((await native({ layout: 'pause', op: 'read', id: left.id, path })).code, 'paused')
      const paused = (await native({ layout: 'pause', op: 'list' })).items
      assert.ok(paused.find(item => item.id === left.id).paused)
      assert.equal((await native({ layout: 'pause', op: 'read', id: right.id, path })).item.id, right.id)
      assert.equal(readFileSync(path, 'utf8'), first.text)
      assert.equal((await native({ layout: 'remove', op: 'read', id: left.id, path })).code, 'missing')
      assert.equal((await native({ layout: 'remove', op: 'list' })).items.length, items.length / 2)
    }
    const local = join(folder, first.path)
    assert.equal((await cli()).status, 0)
    await change('# Team\none\nremote')
    writeFileSync(local, '# Team\nlocal\ntwo')
    await cli([], 'crash')
    const merged = await head()
    assert.equal(merged.text, '# Team\nlocal\nremote')
    writeFileSync(local, '# Team\nnewer\ntwo')
    const review = await cli()
    assert.equal(review.status, 65, review.stderr)
    const receipt = review.stderr.match(/Conflict ([\w-]+:\d+)/)?.[1]
    assert.ok(receipt, review.stderr)
    assert.equal(readFileSync(local, 'utf8'), '# Team\nnewer\ntwo')
    assert.equal(readFileSync(join(folder, '.classy', 'note-' + id, 'remote-' + merged.rev + '.md'), 'utf8'), merged.text)
    const changed = await change('# Team\nlocal\nremote again')
    const stale = await cli(['--resolve', receipt])
    assert.equal(stale.status, 65, stale.stderr)
    const current = stale.stderr.match(/Conflict ([\w-]+:\d+)/)?.[1]
    assert.ok(current?.endsWith(':' + changed.rev), stale.stderr)
    assert.equal(commits.length, 2, 'Review resubmitted a completed edit')
    const combined = '# Team\nnewer\nremote again'
    writeFileSync(local, combined)
    const resolved = await cli(['--resolve', current])
    assert.equal(resolved.status, 0, resolved.stderr)
    assert.equal((await head()).text, combined)

    const moved = await change('# Renamed\nnewer\nremote again')
    assert.notEqual(moved.path, first.path)
    const destination = join(folder, moved.path)
    writeFileSync(destination, moved.text)
    for (let retry = 0; retry < 2; retry++) {
      const collision = await discover()
      assert.equal(collision.status, 65, collision.stderr)
      assert.equal(readFileSync(local, 'utf8'), combined)
      assert.equal(readFileSync(destination, 'utf8'), moved.text)
    }
    unlinkSync(destination)
    const resumed = await discover()
    assert.equal(resumed.status, 0, resumed.stderr)
    assert.equal(existsSync(local), false)
    assert.equal(readFileSync(destination, 'utf8'), moved.text)
    assert.ok(!commits.some(route => route.endsWith('/tree/notes')), 'Published the old path as a new note')

    // Reverting to the original text after a lost reply is still a new edit.
    writeFileSync(destination, moved.text + '\nintermediate')
    assert.notEqual((await cli([], 'disconnect')).status, 0)
    writeFileSync(destination, moved.text)
    assert.equal((await cli()).status, 0)
    assert.equal((await head()).text, moved.text, 'Marked the replica clean before sending its newer edit')

    const source = join(root, 'Photo.png')
    const create = { op: 'create', id: 'same-intent', name: 'Photo.png', path: source, parent: 'root' }
    await native({ op: 'list' })
    writeFileSync(source, media)
    assert.equal((await native(create, 'disconnect')).code, 'connection')
    writeFileSync(source, edited)
    await native(create, 'crash')
    const latest = await native({ op: 'list' })
    const files = latest.items.filter(item => item.name === create.name)
    assert.equal(files.length, 1)
    const saved = await native(create)
    assert.deepEqual(saved.item, files[0])
    assert.deepEqual(await native(create), saved)
    assert.equal(commits.filter(route => route.endsWith('/tree/media')).length, 1)
    assert.equal(commits.filter(route => route.startsWith('PUT ')).length, 1)
    const hydrated = join(root, 'restored.png')
    const read = await native({ op: 'read', id: saved.item.id, path: hydrated, version: saved.item.version })
    assert.equal(read.item.version, saved.item.version)
    assert.deepEqual(readFileSync(hydrated), edited)
    // The OS can supply newer bytes on retry, including an undo to the
    // previously hydrated version. A stale local receipt cannot acknowledge it.
    const write = { op: 'write', id: saved.item.id, version: saved.item.version, path: source }
    writeFileSync(source, media)
    await native(write, 'crash')
    writeFileSync(source, edited)
    const undone = await native(write)
    assert.ok(undone.item, JSON.stringify(undone))
    assert.notEqual(undone.item.version, write.version, 'Acknowledged the stale attachment base')
    assert.equal((await cli()).status, 0)
    const photo = join(folder, create.name)
    assert.deepEqual(readFileSync(photo), edited)
    writeFileSync(photo, media)
    await cli([], 'disconnect')
    writeFileSync(photo, edited)
    assert.equal((await cli()).status, 0)
    assert.deepEqual(readFileSync(photo), edited, 'Downloaded over the local undo')

    const listing = (await native({ op: 'list' })).items
    const mediaItem = listing.find(item => item.id === write.id)
    unlinkSync(hydrated)
    await native({ op: 'read', id: write.id, version: mediaItem.version, path: hydrated })
    assert.deepEqual(readFileSync(hydrated), edited)
    const note = listing.find(item => item.id === id)
    const notePath = join(root, 'Note.md')
    await native({ op: 'read', id, path: notePath, version: note.version })
    const original = readFileSync(notePath, 'utf8')
    const modify = { op: 'write', id, path: notePath, version: note.version }
    writeFileSync(notePath, original + '\ntemporary')
    await native(modify, 'disconnect')
    writeFileSync(notePath, original)
    assert.ok((await native(modify)).item)
    assert.equal((await head()).text, original, 'Acknowledged the stale note base')
    await stress(client, head, change, source, mediaItem, [media, edited])
    await req(a, 'sync/devices/' + device.id, undefined, 'DELETE', 204)
    assert.equal((await native({ op: 'list' })).code, 'auth')
    assert.ok(!(await native(create)).item)
    console.log('Drive recovered interrupted writes and undos, preserved a merge for review and blocked duplicate publication')
  } finally {
    client.close()
  }
}

// Seeded, opt-in longer runs exercise the same real processes and databases.
async function stress({ cli, discover, folder, native }, head, change, source, item, samples) {
  const rounds = Number(process.env.CLASSY_DRIVE_STRESS ?? 0)
  if (!rounds) return
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
  let seed = Number(process.env.CLASSY_DRIVE_SEED ?? 937)
  assert.ok(Number.isSafeInteger(seed))
  console.log('Drive stress', { rounds, seed })
  let note = await head()
  for (let i = 0; i < rounds; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const action = seed % 7
    const failure = seed & 256 ? 'crash' : 'disconnect'
    const local = join(folder, note.path)
    let expected = '# Plan ' + i + '\n' + seed
    if (action === 0) {
      const moved = await change(expected)
      const target = join(folder, moved.path)
      writeFileSync(target, expected)
      assert.equal((await discover()).status, 65)
      assert.equal((await discover()).status, 65)
      assert.equal(readFileSync(local, 'utf8'), note.text)
      unlinkSync(target)
    } else if (action === 1) {
      await change(expected)
    } else if (action === 2) {
      const sent = samples.find(bytes => bytes.length !== item.size)
      const bytes = seed & 512 ? sent : samples.find(bytes => bytes.length === item.size)
      const save = { op: 'write', id: item.id, path: source, version: item.version }
      writeFileSync(source, sent)
      await native(save, failure)
      writeFileSync(source, bytes)
      const saved = await native(save)
      assert.ok(saved.item, JSON.stringify(saved))
      assert.notEqual(saved.item.version, item.version)
      item = saved.item
      const copy = source + '.copy'
      await native({ op: 'read', id: item.id, version: item.version, path: copy })
      assert.deepEqual(readFileSync(copy), bytes)
      unlinkSync(copy)
      expected = note.text
    } else {
      writeFileSync(local, expected)
      if (action !== 3) await cli([], failure)
      if (action === 5) expected = note.text
      if (action === 6) expected += '\nlater save'
      writeFileSync(local, expected)
    }
    const result = await cli()
    assert.equal(result.status, 0, 'Step ' + i + ': ' + result.stderr)
    note = await head()
    assert.equal(note.text, expected, 'Server diverged at step ' + i)
    assert.equal(readFileSync(join(folder, note.path), 'utf8'), expected, 'Disk diverged at step ' + i)
    assert.deepEqual(readdirSync(folder).filter(file => file.endsWith('.md')), [note.path])
    assert.deepEqual(readFileSync(join(folder, item.name)), samples.find(bytes => bytes.length === item.size))
    if (local !== join(folder, note.path)) assert.equal(existsSync(local), false)
  }
  console.log('Drive stress passed', rounds, 'steps')
}
