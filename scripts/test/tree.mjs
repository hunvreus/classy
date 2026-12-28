import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { verifyRecovery } from './drive-recovery.mjs'

function annotated(png, text) {
  const data = Buffer.from('tEXtComment\0' + text)
  const chunk = Buffer.alloc(data.length + 8)
  chunk.writeUInt32BE(data.length - 4)
  data.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(data), chunk.length - 4)
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)])
}

export async function createTestFolder({ req, a, workspace, origin }) {
  const path = 'workspaces/' + workspace
  const parent = (await req(a, path + '/folders', {}, 'POST', 201)).id
  const sub = (await req(a, path + '/folders', { parentFolderId: parent }, 'POST', 201)).id
  await req(a, path + '/folders/' + sub, { name: 'Nested' }, 'PATCH')
  const target = (await req(a, path + '/notes', { parentFolderId: sub }, 'POST', 201)).id
  const media = readFileSync('public/assets/email-logo.png')
  const form = new FormData()
  form.set('destinationFolderId', sub)
  form.set('files', new Blob([media], { type: 'image/png' }), 'Cover.png')
  const response = await fetch(origin + '/api/' + path + '/uploads', {
    method: 'POST', headers: { cookie: a, origin }, body: form,
  })
  assert.equal(response.status, 200, await response.text())
  return { path, parent, sub, target, media }
}

export async function verifyTree({ req, a, workspace, origin, root, note, verifyDesktop, watch, connect, disconnect, stop, start }) {
  const { path, parent, sub, target, media } = await createTestFolder({ req, a, workspace, origin })
  const device = await req(a, 'sync/trees/' + workspace + '/devices', { name: 'Test folder', folder: parent }, 'POST', 201)
  const folder = join(root, 'tree')
  mkdirSync(folder)
  // Keep the HTTP client's socket timers running while the native process works.
  async function run(resolution = '', publish, restore, discover = false, attachments = false) {
    const child = spawn(join(process.cwd(), 'target', 'debug', 'classy-sync'), [folder], {
      env: {
        ...process.env, CLASSY_PUBLISH_ATTACHMENTS: attachments ? '1' : undefined, CLASSY_PUBLISH_NEW: discover ? '1' : undefined, CLASSY_TOKEN: undefined,
        CLASSY_TREE_URL: origin + '/api/sync', CLASSY_RESOLVE: resolution,
        CLASSY_PUBLISH: publish, CLASSY_RESTORE: restore,
      },
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdout.resume()
    const done = once(child, 'close')
    child.stdin.on('error', error => {
      // A missing sync root can be rejected before the CLI reads its token.
      if (error.code !== 'EPIPE') throw error
    })
    child.stdin.end(device.token)
    const [status, signal] = await done
    assert.equal(signal, null, stderr)
    return { status, stderr }
  }
  if (verifyDesktop) await verifyDesktop()
  const collision = (await req(a, path + '/folders', { parentFolderId: parent }, 'POST', 201)).id
  await req(a, path + '/folders/' + collision, { name: 'Collision' }, 'PATCH')
  const blocked = join(folder, 'Collision')
  writeFileSync(blocked, 'keep this file')
  const partial = await run()
  assert.notEqual(partial.status, 0)
  assert.match(partial.stderr, /Collision: Expected a directory/)
  assert.equal(readFileSync(blocked, 'utf8'), 'keep this file')
  assert.deepEqual(readFileSync(join(folder, 'Nested', 'Cover.png')), media)
  assert.ok(readdirSync(join(folder, 'Nested')).some(name => name.endsWith('.md')))
  unlinkSync(blocked)
  const result = await run()
  assert.equal(result.status, 0, result.stderr)
  const detached = folder + '-detached'
  renameSync(folder, detached)
  try {
    assert.match((await run()).stderr, /Missing or symlinked sync root/)
    assert.equal(existsSync(folder), false)
  } finally {
    renameSync(detached, folder)
  }
  const outside = await fetch(origin + '/api/sync/files/' + note + '/head', {
    headers: { authorization: 'Bearer ' + device.token },
  })
  assert.equal(outside.status, 403)
  const create = async (payload, status, recover = false) => {
    const response = await fetch(origin + '/api/sync/tree/notes' + (recover ? '?recover=1' : ''), {
      method: 'POST', headers: { authorization: 'Bearer ' + device.token, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const body = await response.text()
    assert.equal(response.status, status, body)
    return JSON.parse(body)
  }
  const changes = async (since = '', status = 200) => {
    const result = await fetch(origin + '/api/sync/tree?since=' + encodeURIComponent(since), {
      headers: { authorization: 'Bearer ' + device.token },
    })
    assert.equal(result.status, status)
    if (status === 200) return result.json()
  }
  const snapshot = await changes()
  assert.ok(snapshot.cursor)
  await changes(snapshot.cursor, 204)
  const outsideFolder = (await req(a, path + '/folders', {}, 'POST', 201)).id
  await changes(snapshot.cursor, 204)
  await req(a, path + '/folders/' + outsideFolder, { trashed: true }, 'PATCH', 204)
  await req(a, path + '/folders/' + outsideFolder, undefined, 'DELETE', 204)
  const draft = { op: 'receipt', parent, path: 'Receipt.md', text: '# Receipt' }
  await create({ ...draft, parent: null }, 403)
  await create({ ...draft, path: '../escape.md' }, 400)
  const first = await create(draft, 201)
  const diff = await changes(snapshot.cursor)
  // Changes and purges outside the device scope must not invalidate its snapshot.
  assert.equal(diff.base, snapshot.cursor)
  assert.ok(diff.files.some(file => file.id === first.id))
  assert.equal((await changes('unknown.1')).base, undefined)
  await changes(diff.cursor, 204)
  assert.deepEqual(await create(draft, 201), first)
  const receipt = await create(draft, 201, true)
  assert.equal(receipt.id, first.id)
  assert.equal(receipt.hash, createHash('sha256').update(draft.text).digest('hex'))
  await create({ ...draft, text: 'different' }, 409)
  await create({ ...draft, op: 'other' }, 409)
  // Simulate a lost POST response and another local save before restart.
  writeFileSync(join(folder, '.classy', 'publishing.json'), JSON.stringify({ parents: [], request: draft }))
  writeFileSync(join(folder, 'Receipt.md'), '# Receipt\nnewer local bytes')
  const recovered = await run()
  assert.equal(recovered.status, 0, recovered.stderr)
  assert.equal((await req(a, 'sync/files/' + first.id + '/head')).text, '# Receipt\nnewer local bytes')
  const edit = await changes(diff.cursor)
  assert.equal(edit.base, diff.cursor)
  assert.deepEqual(edit.files.map(file => file.id), [first.id])
  assert.equal(edit.media.length, 0)
  if (watch) {
    const daemon = spawn(join(process.cwd(), 'target/debug/classy-sync'), [folder, '--watch'], {
      env: { ...process.env, CLASSY_TREE_URL: origin + '/api/sync', CLASSY_TOKEN: undefined },
    })
    const closed = once(daemon, 'close')
    daemon.stdin.end(device.token)
    let reports = ''
    daemon.stderr.on('data', data => { reports += data })
    let passes = 0
    daemon.stdout.on('data', data => { passes += data.toString().split('synced').length - 1 })
    async function within(check, limit = 5000) {
      const start = performance.now()
      while (!(await check())) {
        assert.ok(performance.now() - start < limit && daemon.exitCode === null, check + ' ' + reports)
        await wait(40)
      }
      return Math.round(performance.now() - start)
    }
    try {
      await within(() => passes >= 2)
      const endpoint = 'sync/files/' + first.id
      const head = () => req(a, endpoint + '/head')
      const local = join(folder, 'Receipt.md')
      await wait(400)
      const current = await head()
      await req(a, endpoint + '/operations', { op: 'watch-web', action: 'edit', base: current.rev, text: '# Receipt\nweb save' })
      const remote = await within(() => existsSync(local) && readFileSync(local, 'utf8').endsWith('web save'))
      const editor = await connect(a, 'collab/' + first.id + '/session')
      try {
        editor.text.insert(editor.text.length, ' in editor')
        const checkpoint = await within(() => existsSync(local) && readFileSync(local, 'utf8').endsWith('web save in editor'), 10000)
        console.log('Editor checkpoint to disk (ms)', checkpoint)
      } finally {
        disconnect()
      }
      const temp = join(folder, '.saving')
      writeFileSync(temp, '# Receipt\ndisk save')
      renameSync(temp, local)
      const disk = await within(async () => (await head()).text.endsWith('disk save'))
      console.log('Watch latency (ms)', { remote, disk })
      await stop()
      assert.equal(readFileSync(local, 'utf8'), '# Receipt\ndisk save')
      assert.deepEqual(readFileSync(join(folder, 'Nested', 'Cover.png')), media)
      writeFileSync(local, '# Receipt\noffline save')
      await within(() => reports.length > 0)
      await start()
      await within(async () => (await head()).text.endsWith('offline save'), 12000)
      console.log('Desktop files and media remained local and watcher replayed an offline save')
    } finally {
      daemon.kill()
      await closed
    }
  }
  const nested = join(folder, 'Nested')
  assert.deepEqual(readFileSync(join(nested, 'Cover.png')), media)
  const initial = join(nested, readdirSync(nested).find(x => x.endsWith('.md')))
  writeFileSync(initial, 'Edited from disk')
  assert.equal((await run()).status, 0)
  const output = 'sync/files/' + target
  const before = await req(a, output + '/head')
  assert.equal(before.text, 'Edited from disk')
  const file = join(nested, before.path)
  assert.equal(existsSync(initial), false)
  assert.equal(readFileSync(file, 'utf8'), before.text)
  await req(a, output + '/operations', { op: 'changed', action: 'edit', base: before.rev, text: 'Online' })
  writeFileSync(file, 'Offline')
  assert.notEqual((await run()).status, 0)
  const review = await run()
  assert.equal(review.status, 65, review.stderr)
  const id = review.stderr.match(/Conflict ([\w-]+:\d+)/)?.[1]
  assert.ok(id, review.stderr)
  assert.equal(readFileSync(file, 'utf8'), 'Offline')
  writeFileSync(file, 'Combined')
  assert.equal((await run(id)).status, 0)
  assert.equal((await req(a, output + '/head')).text, 'Combined')
  const renamed = join(nested, readdirSync(nested).find(x => x.endsWith('.md')))
  assert.equal(readFileSync(renamed, 'utf8'), 'Combined')
  const local = join(nested, 'New.md')
  writeFileSync(local, '# New\nfirst')
  const published = await run('', local)
  assert.equal(published.status, 0, published.stderr)
  const listed = async () => (await (await fetch(origin + '/api/sync/tree', {
    headers: { authorization: 'Bearer ' + device.token },
  })).json()).files
  const entries = await listed()
  assert.equal(entries.length, 3)
  const added = entries.find(entry => entry.id !== target && entry.id !== first.id)
  assert.deepEqual(added.parents, ['Nested'])
  const revision = entry => Number(entry.updated.split('/')[1])
  assert.ok(revision(added) > 0)
  const endpoint = 'sync/files/' + added.id + '/head'
  assert.equal((await req(a, endpoint)).text, '# New\nfirst')
  writeFileSync(local, '# New\nsecond')
  assert.equal((await run()).status, 0)
  assert.equal((await req(a, endpoint)).text, '# New\nsecond')
  const afterEdit = (await listed()).find(entry => entry.id === added.id)
  assert.ok(revision(afterEdit) > revision(added))
  assert.equal(revision((await listed()).find(entry => entry.id === added.id)), revision(afterEdit))
  assert.notEqual((await run('', local)).status, 0)
  assert.equal((await listed()).length, 3)
  const current = join(nested, (await req(a, output + '/head')).path)
  assert.equal(readFileSync(current, 'utf8'), 'Combined')
  unlinkSync(current)
  unlinkSync(local)
  const missing = await run()
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /2 missing local file/)
  const restoreOne = report => {
    const first = JSON.parse(report.stderr.split('\n')[0].replace(/^Error: Missing /, ''))
    assert.ok([target, added.id].includes(first.id))
    return run('', undefined, first.id + ':' + first.rev)
  }
  const oneLeft = await restoreOne(missing)
  assert.match(oneLeft.stderr, /1 missing local file/)
  assert.notEqual(existsSync(current), existsSync(local))
  assert.equal((await restoreOne(oneLeft)).status, 0)
  assert.equal(readFileSync(current, 'utf8'), 'Combined')
  assert.equal(readFileSync(local, 'utf8'), '# New\nsecond')
  assert.equal((await req(a, output + '/head')).text, 'Combined')
  const moved = join(folder, 'New.md')
  renameSync(local, moved)
  assert.notEqual((await run()).status, 0)
  assert.deepEqual((await listed()).find(entry => entry.id === added.id).parents, ['Nested'])
  const item = path + '/notes/' + added.id
  await req(a, item, { parentFolderId: parent }, 'PATCH')
  const confirmed = await run()
  assert.equal(confirmed.status, 0, confirmed.stderr)
  assert.equal(existsSync(local), false)
  assert.equal(readFileSync(moved, 'utf8'), '# New\nsecond')
  const auth = { authorization: 'Bearer ' + device.token }
  const syncUrl = origin + '/api/sync/tree'
  const checkAccess = () => fetch(syncUrl + '?check=access', { headers: auth })
  assert.equal((await checkAccess()).status, 204)
  const asset = async () => (await (await fetch(syncUrl, { headers: auth })).json()).media[0]
  const original = await asset()
  const mediaUrl = syncUrl + '/media/' + original.id
  const put = (body, rev) => fetch(mediaUrl, {
    method: 'PUT', headers: { ...auth, 'If-Match': '"' + rev + '"' }, body,
  })
  const bytes = async url => {
    const res = await fetch(url, { headers: auth })
    assert.equal(res.status, 200)
    return Buffer.from(await res.arrayBuffer())
  }
  const alternate = readFileSync('public/assets/social-card.png')
  assert.equal((await put(Buffer.from('invalid'), original.revision)).status, 400)
  assert.deepEqual(await bytes(mediaUrl), media)
  const accepted = await put(alternate, original.revision)
  assert.equal(accepted.status, 200, await accepted.text())
  assert.ok((await asset()).revision > original.revision)
  assert.equal((await put(media, original.revision)).status, 409)
  assert.deepEqual(await bytes(mediaUrl), alternate)
  if (watch) {
    writeFileSync(join(folder,'Discovered.md'),'# Discovered')
    writeFileSync(join(folder,'.private.md'),'# Hidden')
    const beforePublish = (await listed()).length
    assert.equal((await run()).status,0)
    assert.equal((await listed()).length,beforePublish)
    for (let i=0;i<2;i++) {
      const attempt = await run('', undefined, undefined, true)
      assert.equal(attempt.status,0,attempt.stderr)
      assert.equal((await listed()).length,beforePublish+1)
    }
  }
  const cover = join(nested, 'Cover.png')
  const refreshed = await run()
  assert.equal(refreshed.status, 0, refreshed.stderr)
  assert.deepEqual(readFileSync(cover), alternate)
  const v1 = annotated(media, 'one')
  const v2 = annotated(media, 'two')
  writeFileSync(cover, v1)
  const upload = await run()
  assert.equal(upload.status, 0, upload.stderr)
  assert.deepEqual(await bytes(mediaUrl), v1)
  writeFileSync(cover, v2)
  assert.equal((await run()).status, 0)
  assert.deepEqual(await bytes(mediaUrl), v2)
  const base = await asset()
  const simultaneous = await Promise.all([put(alternate, base.revision), put(media, base.revision)])
  assert.deepEqual(simultaneous.map(res => res.status).sort(), [200, 409])
  const winner = simultaneous[0].ok ? alternate : media
  writeFileSync(cover, v1)
  const conflict = async () => {
    const result = await run()
    assert.notEqual(result.status, 0)
    const key = result.stderr.match(/Attachment conflict ([\w-]+:\d+:[a-f0-9]{64})/)?.[1]
    assert.ok(key, result.stderr)
    return key
  }
  const key = await conflict()
  assert.deepEqual(readFileSync(cover), v1)
  assert.deepEqual(await bytes(mediaUrl), winner)
  const v3 = annotated(media, 'new')
  writeFileSync(cover, v3)
  assert.notEqual((await run('publish:' + key)).status, 0)
  assert.deepEqual(await bytes(mediaUrl), winner)
  const selected = await run('publish:' + await conflict())
  assert.equal(selected.status, 0, selected.stderr)
  assert.deepEqual(await bytes(mediaUrl), v3)
  assert.equal((await put(media, (await asset()).revision)).status, 200)
  writeFileSync(cover, v1)
  const takeServer = await run('download:' + await conflict())
  assert.equal(takeServer.status, 0, takeServer.stderr)
  assert.deepEqual(readFileSync(cover), media)
  const browser = await fetch(origin + '/api/' + path + '/files/' + original.id + '/content', { headers: { cookie: a } })
  assert.equal(browser.status, 200)
  assert.deepEqual(Buffer.from(await browser.arrayBuffer()), media)
  const filePath = path + '/files/' + original.id
  await req(a, filePath, { name: 'Revised' }, 'PATCH')
  assert.deepEqual(await bytes(mediaUrl), media)
  const movedAsset = await asset()
  await req(a, filePath, { parentFolderId: null }, 'PATCH')
  assert.equal((await put(alternate, movedAsset.revision)).status, 403)
  await req(a, filePath, { parentFolderId: sub }, 'PATCH')
  assert.deepEqual(await bytes(mediaUrl), media)
  const postFile = (op, name, data, folderId = sub) => fetch(syncUrl + '/media?' + new URLSearchParams({
    op, name, parent: folderId,
  }), {
    method: 'POST', headers: { ...auth, 'x-classy-sha256': createHash('sha256').update(data).digest('hex') },
    body: data,
  })
  const uploaded = await postFile('one', 'Replay.png', media)
  assert.equal(uploaded.status, 200)
  const receiptFile = await uploaded.json()
  const preflight = op => fetch(syncUrl + '/media?' + new URLSearchParams({
    op, name: 'Replay.png', parent: sub, check: String(media.length),
  }), { method: 'POST', headers: auth })
  assert.deepEqual((await (await preflight('one')).json()).created, { ...receiptFile, size: media.length })
  assert.equal((await preflight('two')).status, 409)
  assert.deepEqual(await (await postFile('one', 'Replay.png', media)).json(), receiptFile)
  assert.equal((await postFile('one', 'Replay.png', alternate)).status, 409)
  assert.equal((await postFile('two', 'Replay.png', alternate)).status, 409)
  assert.equal((await postFile('outside', 'Outside.png', media, workspace)).status, 403)
  assert.equal((await postFile('bad', 'Invalid.png', Buffer.from('invalid'))).status, 400)
  assert.deepEqual(await bytes(syncUrl + '/media/' + receiptFile.id), media)
  // The server committed the create, but the response was lost before the next local edit.
  const journal = join(folder, '.classy', 'attachments.json')
  const index = existsSync(journal) ? JSON.parse(readFileSync(journal)) : { tracked: [], local: [], pending: {} }
  index.pending['Nested/Replay.png'] = 'one'
  writeFileSync(journal, JSON.stringify(index))
  writeFileSync(join(nested, 'Replay.png'), alternate)
  const firstScan = await run('', undefined, undefined, true)
  assert.deepEqual(await bytes(syncUrl + '/media/' + receiptFile.id), alternate)
  assert.equal((await preflight('one')).status, 409)
  const archive = join(nested, 'Photos.zip')
  writeFileSync(archive, 'local only')
  writeFileSync(join(nested, 'New.png'), media)
  const mixed = await run('', undefined, undefined, true)
  assert.match(mixed.stderr, /Photos.zip: This file type/)
  assert.equal(readFileSync(archive, 'utf8'), 'local only')
  const list = async () => (await (await fetch(syncUrl, { headers: auth })).json()).media
  const newAsset = (await list()).find(entry => entry.name === 'New.png')
  assert.ok(newAsset, mixed.stderr + firstScan.stderr)
  assert.deepEqual(await bytes(syncUrl + '/media/' + newAsset.id), media)
  unlinkSync(archive)
  await run('', undefined, undefined, true)
  assert.equal((await list()).filter(entry => entry.name === 'New.png').length, 1)
  assert.ok(!readFileSync(join(folder, '.classy', 'issues.json'), 'utf8').includes('Photos.zip'))
  if (watch) {
    // The menu bar and tray hold the credential pipe open between passes.
    const helper = spawn(join(process.cwd(), 'target/debug/classy-sync'), [folder, '--signals', '--local'], {
      env: { ...process.env, CLASSY_TREE_URL: origin + '/api/sync', CLASSY_TOKEN: undefined },
    })
    const closed = once(helper, 'close')
    const signal = async () => {
      const [data] = await once(helper.stdout, 'data', { signal: AbortSignal.timeout(5000) })
      assert.equal(data.toString().trim(), 'sync')
    }
    try {
      helper.stdin.write(device.token + '\n')
      await signal()
      const saved = signal()
      writeFileSync(join(nested, 'Toolbar.png'), media)
      await saved
      const pass = await run('', undefined, undefined, false, true)
      assert.equal(pass.status, 0, pass.stderr)
      assert.equal(existsSync(cover), false)
      assert.deepEqual(readFileSync(join(nested, 'Revised.png')), media)
      const revised = (await list()).filter(row => ['Cover.png', 'Revised.png'].includes(row.name))
      assert.deepEqual(revised.map(row => [row.id, row.name]), [[original.id, 'Revised.png']])
      assert.deepEqual(await bytes(mediaUrl), media)
      const file = (await list()).find(row => row.name === 'Toolbar.png')
      assert.ok(file)
      assert.deepEqual(await bytes(syncUrl + '/media/' + file.id), media)
    } finally {
      helper.stdin.end()
      assert.deepEqual(await closed, [0, null])
    }
  }
  const subtree = path + '/folders/' + parent
  await req(a, subtree, { trashed: true }, 'PATCH', 204)
  await changes(edit.cursor, 409)
  assert.equal((await checkAccess()).status, 409)
  assert.equal((await run()).status, 65)
  await req(a, subtree, { trashed: false }, 'PATCH')
  assert.equal((await changes(edit.cursor)).base, undefined)
  const revoke = () => req(a, 'sync/devices/' + device.id, undefined, 'DELETE', 204)
  if (watch) {
    const helper = spawn(join(process.cwd(), 'target/debug/classy-sync'), [folder, '--signals'], {
      env: { ...process.env, CLASSY_TREE_URL: origin + '/api/sync', CLASSY_TOKEN: undefined },
    })
    try {
      helper.stdin.write(device.token + '\n')
      await once(helper.stdout, 'data', { signal: AbortSignal.timeout(5000) })
      const stopped = once(helper, 'exit', { signal: AbortSignal.timeout(8000) })
      await revoke()
      assert.deepEqual(await stopped, [77, null])
    } finally {
      helper.stdin.end()
    }
  } else await revoke()
  await changes(edit.cursor, 401)
  assert.equal((await checkAccess()).status, 401)
  assert.match((await run()).stderr, /401/)
  await create(draft, 401)
  assert.equal((await put(media, original.revision)).status, 401)

  await req(a, subtree, { trashed: true }, 'PATCH', 204)
  assert.ok((await req(a, item)).deletedAt)
  await req(a, subtree, { trashed: false }, 'PATCH')
  assert.equal((await req(a, item)).content, '# New\nsecond')
  assert.equal((await req(a, item)).deletedAt, null)
  await req(a, subtree, { trashed: true }, 'PATCH', 204)
  await req(a, subtree, undefined, 'DELETE', 204)
  await req(a, item, undefined, 'GET', 404)
  await verifyRecovery({ root, origin, req, a, workspace, media, edited: annotated(media, 'edited') })
}
