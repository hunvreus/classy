import { verifyCheckpoints, verifyDriveAccess } from './live-notes.mjs'
import { verifyPackages } from './packages.mjs'
import { benchmarkStartup } from './startup.mjs'
import { verifyLocalFiles } from './local-files.mjs'
import { pdf, verifyFiles } from './file-viewer.mjs'
import { verifyAgentTools } from "./agent-tools.mjs"
import { createTestFolder, verifyTree } from './tree.mjs'
import { verifyPersonalAgents, verifyOffline, verifyPropertyConflict, verifyPublicNote, verifyWriters } from './offline.mjs'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdtempSync, mkdirSync, renameSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { WebSocket } from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import JSZip from 'jszip'

const codes = new Map()
const deliveries = []
const mail = createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    const message = JSON.parse(body)
    if (message.to) {
      deliveries.push(message)
      return res.end()
    }
    const { email, otp } = message
    codes.set(email, otp)
    mail.emit('otp', email, otp)
    res.end()
  })
})
mail.listen(0, '127.0.0.1')
await once(mail, 'listening')
const random = () => randomBytes(36).toString('hex')
const json = path => JSON.parse(readFileSync(path, 'utf8'))

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (await condition()) return
    await wait(150)
  }
  throw new Error('Timed out waiting for ' + condition)
}

async function exercise(worker, port) {
  const host = process.argv.includes('--editor-only') && !process.argv.includes('--editor-hostname') ? '127.0.0.1' : 'localhost'
  const origin = 'http://' + host + ':' + port
  mkdirSync(resolve('.tmp'), { recursive: true })
  const root = mkdtempSync(resolve('.tmp/accounts-'))
  const config = resolve(root, 'tsconfig.json')
  const interrupted = resolve(root, 'interrupted.json')
  const project = worker ? 'tsconfig.worker.json' : 'tsconfig.json'
  const paths = json(project).compilerOptions.paths
  paths['@/server/email/service'] = ['./scripts/test/email.ts']
  writeFileSync(config, JSON.stringify({ extends: resolve(project), compilerOptions: { paths } }))
  writeFileSync(interrupted, JSON.stringify({
    extends: resolve(project),
    compilerOptions: { paths: { ...paths, '@/server/drive/room': ['./scripts/test/interrupted-room.ts'] } },
  }))
  const vars = {
    TEST_MAIL_PORT: String(mail.address().port),
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: random(), COLLAB_TOKEN_SECRET: random(),
    COLLAB_INTERNAL_SECRET: random(),
    EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'local@classy.test', RESEND_API_KEY: 'mock',
    GOOGLE_CLIENT_ID: '', GITHUB_CLIENT_ID: '',
  }
  const wrangler = 'node_modules/.bin/wrangler'
  const common = ['--local', '--config', 'apps/worker/wrangler.app.jsonc', '--persist-to', root]
  // A localhost listener can bind only ::1 while fetch and desktop clients use 127.0.0.1.
  const env = { ...process.env, ...vars, WRANGLER_SEND_METRICS: 'false', CLASSY_VOLUME: join(root, 'data'),
    HOST: '127.0.0.1', PORT: String(port), COLLAB_WS_PORT: String(port + 1), WORKER_IDLE_DELAY_MS: '300' }
  const envFile = join(root, '.env.test')
  writeFileSync(envFile, Object.entries(vars).map(([k, v]) => k + '=' + v).join('\n'), { mode: 0o600 })
  const server = join(root, 'server.mjs')
  let child, builtConfig
  async function start(tsconfig = config) {
    if (!worker && tsconfig !== builtConfig) {
      buildSync({
        entryPoints: ['apps/server/src/start.ts'], bundle: true, alias: { yjs: './apps/server/src/yjs.cjs' },
        banner: { js: "import {createRequire as nodeRequire} from 'node:module';const require=nodeRequire(import.meta.url)" },
        tsconfig, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: server,
      })
      builtConfig = tsconfig
    }
    child = worker ? spawn(wrangler, ['dev', ...common, '--tsconfig', tsconfig, '--port', String(port),
      '--env-file', envFile, '--show-interactive-dev-session=false'], { env, stdio: 'inherit' }) :
      spawn(process.execPath, [server], { env, stdio: 'inherit' })
    await until(async () => {
      assert.equal(child.exitCode, null)
      return (await fetch(origin + '/api/ready').catch(() => null))?.ok
    })
  }
  async function stop() {
    if (child?.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await exited
    }
  }
  async function request(cookie, path, data, method = data ? 'POST' : 'GET', status = 200) {
    const res = await fetch(origin + '/api/' + path, {
      headers: { cookie, origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), method,
    })
    assert.equal(res.status, status, path)
    return res
  }
  async function req(...args) {
    const res = await request(...args)
    if (res.status !== 204) return res.json()
  }
  async function signInDesktop(native) {
    function deliver(email, otp) {
      if (email === 'alice@classy.test') native.stdin.end(otp + '\n')
    }
    mail.on('otp', deliver)
    try {
      const [status, signal] = await once(native, 'exit')
      assert.equal(status, 0, signal ?? 'Native lifecycle test failed')
    } finally {
      mail.off('otp', deliver)
    }
  }
  async function login(email) {
    codes.delete(email)
    await req('', 'auth/email-otp/send-verification-otp', { email, type: 'sign-in' })
    assert.ok(codes.has(email))
    const response = await request('', 'auth/sign-in/email-otp', { email, otp: codes.get(email) })
    return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  }
  class BrowserSocket extends WebSocket {
    constructor(url, protocols) { super(url, protocols, { origin }) }
  }
  const editors = []
  async function connect(cookie, session) {
    const { token, room, endpoint, initialState } = await req(cookie, session)
    assert.equal(endpoint, 'ws://' + host + ':' + port)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Buffer.from(initialState, 'base64url'))
    const provider = new WebsocketProvider(endpoint, room, doc, {
      WebSocketPolyfill: BrowserSocket, params: { token }, disableBc: true,
    })
    editors.push({ doc, provider })
    await until(() => provider.synced)
    return { text: doc.getText('content'), provider }
  }
  function disconnect() {
    for (const { provider, doc } of editors.splice(0)) {
      provider.destroy()
      doc.destroy()
    }
  }
  try {
    if (worker) {
      execFileSync(wrangler, ['d1', 'migrations', 'apply', 'DIRECTORY', ...common], { env })
    }
    await start(process.argv.some(flag => ['--tree-only', '--packages-only', '--startup-only', '--editing-only'].includes(flag)) ? config : interrupted)
    const a = await login('alice@classy.test')
    const b = await login('bob@classy.test')
    const workspace = (await req(a, 'workspaces')).workspaces[0].id
    if (process.argv.includes('--startup-only')) {
      return await benchmarkStartup({ origin, req, owner: a, newcomer: b, workspace, until, connect })
    }
    if (process.argv.includes('--editing-only')) {
      const { benchmarkEditing } = await import('./editor-benchmark.mjs')
      return await benchmarkEditing({ origin, req, owner: a, workspace, until })
    }
    if (process.argv.includes('--editor-only')) {
      assert.ok(!worker && process.env.CLASSY_TAURI_TEST)
      await req(a, 'onboarding', { action: 'complete' })
      await req(a, 'user/config', { config: { appearance: { theme: 'dark' } } }, 'PATCH')
      const { path, parent, sub, target, media } = await createTestFolder({ req, a, workspace, origin })
      await req(a, path + '/folders/' + parent, { name: 'Parent' }, 'PATCH')
      const folder = join(root, 'tauri')
      const native = spawn(process.env.CLASSY_TAURI_TEST, [], {
        env: { ...process.env, CLASSY_TEST_WORKSPACE: workspace, CLASSY_TEST_PDF: pdf(), CLASSY_TEST_DIR: folder, CLASSY_TEST_ORIGIN: origin },
        stdio: ['pipe', 'inherit', 'inherit'], timeout: 120000,
      })
      await signInDesktop(native)
      const entries = await req(a, path + '/entries')
      const uploaded = entries.files.find(file => file.name === 'Uploaded.png')
      assert.equal(uploaded?.parentFolderId, sub, 'Expected an attachment in the synced folder')
      const image = await request(a, path + '/files/' + uploaded.id + '/content')
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), media)
      const published = entries.notes.find(note => note.parentFolderId === sub && note.id !== target)
      assert.equal(published?.parentFolderId, sub, 'Expected a new note in the synced folder')
      const head = await req(a, 'sync/files/' + published.id + '/head')
      assert.equal(head.text, 'Note from desktop\n')
      const restored = readdirSync(join(folder, 'Classy/Replica/Parent/Nested')).find(name => name.endsWith('.md') && name !== 'Published.md')
      assert.deepEqual(readFileSync(join(folder, 'Classy/Replica/Parent/Nested', restored)), readFileSync(join(folder, 'held.md')))
      assert.deepEqual(readFileSync(join(folder, 'Classy/Replica/Parent/Nested/Cover.png')), media)
      console.log('Verified uploaded attachment bytes, published Markdown and restored note')
      assert.equal(readFileSync(join(folder, 'Draft.md'), 'utf8'), 'Edited on disk\r\n')
      return
    }
    const checkpoints = () => verifyCheckpoints({ cookie: a, guest: b, workspace, req, connect, disconnect, until, worker })
    const watch = () => verifyDriveAccess({ origin, workspace, req, owner: a, login })
    if (process.argv.includes('--checkpoints-only')) return await checkpoints()
    if (process.argv.includes('--watch-only')) return await watch()
    if (process.argv.includes('--packages-only')) return await verifyPackages({ origin, workspace, a, req, root })
    if (process.argv.includes('--local-files-only')) {
      await req(a, 'onboarding', { action: 'complete' })
      return await verifyLocalFiles(origin, a, (await req(a, 'workspaces')).workspaces[0].handle)
    }
    if (process.argv.includes("--agent-only")) return await verifyAgentTools({origin, workspace, a, req})
    const bob = (await req(b, 'navigation/session')).user.id
    const base = 'workspaces/' + workspace + '/notes'
    const note = (await req(a, base, {}, 'POST', 201)).id
    const propertyConflict = () => verifyPropertyConflict({ origin, req, a, b, workspace, until })
    if (process.argv.includes('--offline-only')) {
      for (const cookie of [a, b]) await req(cookie, 'onboarding', { action: 'complete' })
      await propertyConflict()
      const { handle } = (await req(a, 'workspaces')).workspaces[0]
      const other = (await req(a, base, {}, 'POST', 201)).id
      return await verifyOffline({
        origin, handle, workspace, note, other, cookie: a, until,
        readHead: (id = note) => req(a, 'sync/files/' + id + '/head'),
      })
    }
    if (process.argv.includes('--tree-only')) {
      await verifyTree({ req, a, workspace, origin, root, note, watch: true, connect, disconnect, stop, start })
      console.log((worker ? 'Worker' : 'Node') + ' Drive sync passed')
      return
    }
    const path = base + '/' + note
    const session = 'collab/' + note + '/session'
    await req(b, session, undefined, 'GET', 404)
    deliveries.length = 0
    const drain = async () => {
      if (worker) {
        const result = await fetch(origin + '/cdn-cgi/handler/scheduled?cron=*+*+*+*+*', { method: 'POST' })
        assert.ok(result.ok)
      }
    }
    const inbox = async cookie => (await req(cookie, 'user/notifications')).notifications
    const carol = await login('carol@classy.test')
    const admin = 'workspaces/' + workspace
    const inviteBob = () => req(a, admin + '/invites', { email: 'bob@classy.test', role: 'admin' }, 'POST', 201)
    const removeBob = admin + '/members/' + bob + '/remove'
    await inviteBob()
    await drain()
    await until(async () => (await inbox(b)).some(row => row.type === 'workspace.invited'))
    const aliceId = (await req(a, 'navigation/session')).user.id
    await req(b, admin + '/members/' + aliceId + '/remove?revokeDelegated=true', {}, 'POST', 403)
    await req(b, path + '/shares', { email: 'carol@classy.test', accessLevel: 'edit' }, 'PUT')
    const reader = { email: 'bob@classy.test', accessLevel: 'view' }
    const duplicate = await req(a, path + '/shares', reader, 'PUT', 409)
    assert.equal(duplicate.code, 'already_workspace_member')
    await req(a, removeBob, {})
    await req(carol, session)
    // A guest share can predate membership and survive its removal.
    await req(b, session, undefined, 'GET', 404)
    await req(a, path + '/shares', reader, 'PUT')
    await inviteBob()
    await req(a, removeBob + '?revokeDelegated=true', {})
    await req(carol, session, undefined, 'GET', 404)
    await req(b, session)
    await req(b, 'sync/files/' + note + '/operations', {
      op: 'reader', action: 'edit', base: 1, text: 'denied',
    }, 'POST', 404)
    await req(a, path + '/shares', { email: 'bob@classy.test', accessLevel: 'edit' }, 'PUT')
    await req(b, 'user', { name: 'Bob', handle: 'bob-test' }, 'PATCH')
    await req(carol, 'user', { name: 'Carol', handle: 'carol-test' }, 'PATCH')
    await req(b, 'user/notifications', { action: 'setting', type: 'comment.mention', email: false })
    const comments = path + '/comments'
    const discussion = await req(a, comments, {
      body: '@bob-test @bob-test @carol-test', anchorStart: '0', anchorEnd: '0', createdText: '',
    }, 'POST', 201)
    await req(b, comments, { threadId: discussion.id, body: 'Reply' }, 'POST', 201)
    await drain()
    await until(async () => (await inbox(a)).some(row => row.type === 'comment.reply'))
    await until(async () => (await inbox(b)).some(row => row.type === 'comment.mention'))
    const received = await inbox(b)
    assert.equal(received.filter(row => row.type === 'resource.shared').length, 1)
    assert.equal(received.filter(row => row.type === 'comment.mention').length, 1)
    assert.ok(!(await inbox(carol)).some(row => row.type === 'comment.mention'))
    await until(() => deliveries.some(message => message.to === 'alice@classy.test' && message.subject.includes('replied')))
    assert.ok(!deliveries.some(message => message.subject.includes('mentioned')))
    const email = 'dana@classy.test'
    await req(a, admin + '/invites', { email, role: 'member' }, 'POST', 201)
    const settings = await req(a, admin + '/settings')
    const link = 'invites/' + settings.invites.find(invite => invite.email === email).id
    assert.deepEqual(await req('', link), {
      status: 'sign_in', maskedEmail: 'da**@classy.test', methods: { email: true, google: false, github: false },
    })
    assert.deepEqual(await req(b, link), { status: 'wrong_account' })
    const dana = await login(email)
    assert.deepEqual(await req(dana, link), { status: 'ready', destinationPath: '/' + settings.workspace.handle })
    assert.deepEqual(await req(b, link), { status: 'unavailable' })
    const member = (await req(dana, 'navigation/session')).user.id
    await req(a, admin + '/members/' + member + '/remove', {})
    assert.deepEqual(await req(dana, link), { status: 'unavailable' })
    console.log('Delegated revocation, invitations, shares, mentions, preferences and replies passed')
    if (process.argv.includes('--access-only')) return
    const alice = await connect(a, session)
    const other = await connect(b, session)
    const agent = await req(a, 'user/agents', { name: 'Editor check', expiresInDays: 1, access: 'edit', selectedWorkspaces: null }, 'POST', 201)
    const presence = () => fetch(origin + '/api/agent/notes/' + note + '/presence', {
      method: 'POST', headers: { authorization: 'Bearer ' + agent.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'reading', selection: { anchor: 0, head: 0 } }),
    })
    assert.equal((await presence()).status, 200)
    await until(() => [...alice.provider.awareness.getStates().values()].some(state => state.agent?.id === agent.agent.id))
    alice.text.insert(0, '# Test\n\nfirst\nlast')
    await until(() => other.text.toString().endsWith('last'))
    other.text.insert(other.text.length, ' remote')
    await until(() => alice.text.toString().endsWith(' remote'))
    const agentUrl = origin + '/api/agent/notes/' + note
    const headers = { authorization: 'Bearer ' + agent.token, 'Content-Type': 'application/json' }
    const snapshot = await (await fetch(agentUrl + '/snapshot', { headers })).json()
    const comment = await fetch(agentUrl + '/ops', {
      method: 'POST', headers,
      body: JSON.stringify({
        type: 'comment.add', baseToken: snapshot.mutationBase.token, anchor: { quote: 'first' }, text: 'Check this line',
      }),
    })
    const result = await comment.json()
    assert.equal(comment.status, 200, JSON.stringify(result))
    await until(async () => (await req(a, path)).content.endsWith(' remote'))
    assert.deepEqual(result.selection, { anchor: 8, head: 13 })
    const cursor = () => [...alice.provider.awareness.getStates().values()]
      .find(state => state.agent?.id === agent.agent.id)?.agent.selection
    await until(() => cursor()?.anchor === 8 && cursor()?.head === 13)
    await until(() => cursor()?.anchor === 13 && cursor()?.head === 13)
    assert.equal((await presence()).status, 200)
    await until(() => cursor()?.head === 0)
    console.log('Agent comment selection and collapse passed')
    await req(a, 'user/agents', { agentId: agent.agent.id }, 'DELETE')
    assert.equal((await presence()).status, 401)
    const file = 'sync/files/' + note
    const device = await req(a, file + '/devices', { name: 'Mac' }, 'POST', 201)
    function replica(folderName, token) {
      const folder = join(root, folderName)
      mkdirSync(folder)
      return {
        run: () => execFileSync(join(process.cwd(), 'target', 'debug', 'classy-sync'), [folder], {
          env: { ...env, CLASSY_TOKEN: token, CLASSY_FILE_URL: origin + '/api/' + file },
        }).toString().trim(),
        path: () => join(folder, readdirSync(folder).find(x => x.endsWith('.md'))),
      }
    }
    const { run, path: localPath } = replica('replica', device.token)
    assert.equal(run(), '1')
    const md = localPath()
    writeFileSync(md, readFileSync(md, 'utf8').replace('first', 'from disk'))
    alice.text.insert(alice.text.length, ' browser')
    await until(() => other.text.toString().endsWith(' browser'))
    assert.equal(run(), '3')
    await until(() => other.text.toString().includes('from disk'))
    const text = readFileSync(md, 'utf8')
    assert.equal(other.text.toString(), text)
    assert.equal(text, '# Test\n\nfrom disk\nlast remote browser')
    const stale = { action: 'edit', base: 1, op: 'offline-save', text: '# Test\n\nreplacement\nlast remote' }
    const submit = operation => req(a, file + '/operations', operation)
    const rejected = await submit(stale)
    assert.ok(rejected.conflict)
    assert.deepEqual((await req(b, file + '/head')).conflicts, [])
    await req(b, file + '/operations', {
      action: 'resolve', op: 'other-account', base: rejected.rev, conflict: rejected.conflict, text,
    }, 'POST', 403)
    await req(a, path + '/shares', { granteeId: bob }, 'DELETE')
    await until(() => !other.provider.wsconnected)
    await req(b, session, undefined, 'GET', 404)
    disconnect()
    const interruptedWrites = []
    for (const phase of ['before', 'after']) {
      const target = (await req(a, base, {}, 'POST', 201)).id
      const url = 'sync/files/' + target
      const head = await req(a, url + '/head')
      const edit = { action: 'edit', base: head.rev, op: 'retry', text: head.text + '\ninterrupt-' + phase }
      await req(a, url + '/operations', edit, 'POST', 503)
      assert.equal((await req(a, base + '/' + target)).content, head.text)
      interruptedWrites.push({ url, edit, target })
    }
    await stop()
    await start()
    for (const { url, edit, target } of interruptedWrites) {
      const head = await req(a, url + '/head')
      assert.equal(head.text, edit.text)
      assert.equal(head.rev, edit.base + 1)
      assert.deepEqual(await req(a, url + '/operations', edit), { rev: head.rev })
      assert.equal((await req(a, url + '/head')).rev, head.rev)
      assert.equal((await req(a, base + '/' + target)).content, edit.text)
    }
    console.log('Interrupted publication and lost acknowledgement recovered once after restart')
    assert.equal(run(), '3')
    assert.equal((await req(a, path)).content, text)
    assert.deepEqual(await submit(stale), rejected)
    const recovered = await req(a, file + '/head')
    assert.equal(recovered.conflicts.length, 1)
    assert.equal(recovered.conflicts[0].id, rejected.conflict)
    assert.deepEqual(recovered.conflicts[0].operation, stale)
    const resolution = { action: 'resolve', op: 'keep-head', base: recovered.rev, conflict: rejected.conflict, text }
    const accepted = await submit(resolution)
    assert.ok(!accepted.conflict)
    assert.deepEqual(await submit(resolution), accepted)
    const resolved = await req(a, file + '/head')
    assert.equal(resolved.text, text)
    assert.deepEqual(resolved.conflicts, [])
    console.log('Account-scoped conflict and resolution replay passed after restart')
    await req(a, 'sync/devices/' + device.id, undefined, 'DELETE', 204)
    assert.equal((await fetch(origin + '/api/' + file + '/head', {
      headers: { authorization: 'Bearer ' + device.token },
    })).status, 401)
    const denied = await fetch(origin + '/api/' + file + '/operations', {
      method: 'POST', headers: { authorization: 'Bearer ' + device.token, 'content-type': 'application/json' },
      body: JSON.stringify(stale),
    })
    assert.equal(denied.status, 401)
    const exports = 'workspaces/' + workspace + '/exports'
    const archive = await req(a, exports, { scope: 'workspace' }, 'POST', 202)
    if (worker) await fetch(origin + '/cdn-cgi/handler/scheduled?cron=*+*+*+*+*', { method: 'POST' })
    await until(async () => (await req(a, exports)).exports.find(item => item.id === archive.id)?.status === 'done')
    const download = async () => Buffer.from(await (await request(a, exports + '/' + archive.id + '/content')).arrayBuffer())
    const bytes = await download()
    const zip = await JSZip.loadAsync(bytes)
    const markdown = await Promise.all(zip.file(/\.md$/).map(file => file.async('string')))
    assert.ok(markdown.includes(text))
    await stop()
    // Restore all storage together. Keep the original offline while testing the copy.
    const data = join(root, worker ? 'v3' : 'data')
    const backup = join(root, 'backup')
    cpSync(data, backup, { recursive: true })
    renameSync(data, join(root, 'original'))
    cpSync(backup, data, { recursive: true })
    await start()
    assert.deepEqual(await download(), bytes)
    await req(b, session, undefined, 'GET', 404)
    assert.equal((await fetch(origin + '/api/' + file + '/head', {
      headers: { authorization: 'Bearer ' + device.token },
    })).status, 401)
    assert.deepEqual(await submit(resolution), accepted)
    assert.deepEqual(await req(a, file + '/head'), resolved)
    console.log('Restored export bytes, revocation, permissions, room head and operation receipt passed')
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => req(a, base, {}, 'POST', 201)))
    assert.equal(new Set(concurrent.map(row => row.name)).size, concurrent.length)
    const verifyDesktop = process.env.CLASSY_DESKTOP_TEST && (async () => {
      const folder = join(root, 'desktop')
      mkdirSync(folder)
      const native = spawn(process.env.CLASSY_DESKTOP_TEST, [origin, folder], {
        stdio: ['pipe', 'inherit', 'inherit'], timeout: 80000,
      })
      await signInDesktop(native)
    })
    await checkpoints()
    await watch()
    await verifyPersonalAgents(origin, a, workspace)
    await verifyTree({ req, a, workspace, origin, root, note, verifyDesktop, watch: true, connect, disconnect, stop, start })
    const handle = (await req(a, 'workspaces')).workspaces[0].handle
    await req(b, 'onboarding', { action: 'complete' })
    const preview = markdown => req(a, 'user/config', { config: { editor: { previews: { markdown } } } }, 'PATCH')
    await preview(true)
    await req(b, 'user/config', { config: { editor: { previews: { markdown: false } } } }, 'PATCH')
    await req(a, path + '/shares', { email: 'bob@classy.test', accessLevel: 'edit' }, 'PUT')
    const active = await req(a, file + '/devices', { name: 'Writers' }, 'POST', 201)
    const disk = replica('writers', active.token)
    disk.run()
    assert.equal(readFileSync(disk.path(), 'utf8'), text)
    writeFileSync(disk.path(), text.replace('Test', 'Updated'))
    await verifyWriters({
      origin, handle, note, a, b, until, readHead: () => req(a, file + '/head'),
      saveDisk() {
        disk.run()
        return readFileSync(disk.path(), 'utf8')
      },
    })
    await req(a, 'sync/devices/' + active.id, undefined, 'DELETE', 204)
    // A desktop client can retry after revocation if saving local settings failed.
    await req(a, 'sync/devices/' + active.id, undefined, 'DELETE', 204)
    await req(a, path + '/shares', { granteeId: bob }, 'DELETE')
    await verifyPublicNote({
      origin, handle, note, share: accessLevel => req(a, path + '/shares', { accessLevel }, 'PATCH'),
    })
    await verifyFiles({ origin, workspace, handle, a, b, req })
    const backgroundNote = (await req(a, base, {}, 'POST', 201)).id
    const indexed = (await req(a, base, {}, 'POST', 201)).id
    const syncPath = 'sync/files/' + indexed
    const head = await req(a, syncPath + '/head')
    const links = Array.from({ length: 25 }, (_, i) => '[[Page ' + i + ']]').join(' ')
    await req(a, syncPath + '/operations', { action: 'edit', op: 'index-links', base: head.rev, text: links })
    await until(async () => (await req(a, base + '/' + indexed + '/refs')).outbound.length === 25)
    console.log('Drive edits indexed all 25 links')
    await propertyConflict()
    await verifyOffline({
      origin, handle, workspace, note, other: backgroundNote, cookie: a, until,
      readHead: (id = note) => req(a, 'sync/files/' + id + '/head'),
    })
    console.log((worker ? 'Worker' : 'Node') + ' account sync, restart, revocation and export passed')
  } finally {
    disconnect()
    await stop()
    rmSync(root, { recursive: true, force: true })
  }
}

try {
  mkdirSync('.tmp', { recursive: true })
  if (!process.argv.includes('--worker-only')) await exercise(false, process.argv.includes('--tree-only') ? 18820 : process.argv.includes('--agent-only') ? 18816 : 18810)
  if (!process.argv.includes('--node-only')) await exercise(true, process.argv.includes('--tree-only') ? 18822 : 18812)
} finally {
  mail.close()
}
