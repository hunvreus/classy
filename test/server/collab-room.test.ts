import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import WebSocket, { WebSocketServer } from 'ws'
import { RoomConnection } from '@/server/collab/connection'
import { roomEditors } from '@/server/collab/access'
import { issueCollabToken } from '@/server/collab/token'
import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { docs, getPersistence, getYDoc, type WSSharedDoc } from 'y-websocket/bin/utils'
import { applyRefRewriteToActiveCollabDoc, checkpointCollabNotes, listActiveCollabAgentPresence, upsertActiveCollabAgentPresence } from '@/server/collab/invalidation'
import { flushRoomState, loadOrCreateDocState } from '@/server/collab/state'
import { getCollabSessionData } from '@/server/collab/session'

const Y = createRequire(import.meta.url)('yjs') as typeof import('yjs')
vi.mock('@/server/workspace/permissions', async load => ({
  ...await load<typeof import('@/server/workspace/permissions')>(),
  requireNoteCheckpoint: async (userId: string) => ({
    note: { id: 'one', locked: false, content: 'stored' }, workspace: { id: 'workspace' },
    accessLevel: userId === 'reader' ? 'view' : 'edit',
  }),
}))
vi.mock('dotenv', () => ({ config: vi.fn() }))
vi.mock('@/server/collab/access', async load => ({
  ...await load<typeof import('@/server/collab/access')>(),
  roomEditors: vi.fn(async (_note: string, users: Iterable<string>) => new Map([...users].map(id => [id, 'workspace']))),
}))
vi.mock('@/server/collab/state', async (load) => ({
  ...await load<typeof import('@/server/collab/state')>(),
  flushRoomState: vi.fn(),
  loadOrCreateDocState: vi.fn(),
}))

const actor = { kind: 'user', userId: 'alice' } as const
const flushed = { changed: true, versionId: 'version' }
let server: typeof import('@/server/collab/runtime')
let persisted: Buffer

beforeAll(async () => {
  vi.stubEnv('COLLAB_TOKEN_SECRET', 'test-rooms')
  vi.stubEnv('COLLAB_ALLOWED_ORIGINS', 'http://test.invalid')
  vi.stubEnv('COLLAB_WS_PORT', '0')
  vi.stubEnv('COLLAB_FLUSH_DEBOUNCE_MS', '10')
  server = await import('@/server/collab/runtime')
  vi.mocked(loadOrCreateDocState).mockImplementation(async () => persisted)
})

afterEach(() => {
  for (const doc of docs.values()) doc.destroy()
  docs.clear()
  vi.clearAllMocks()
})

afterAll(async () => {
  await server.shutdown('test')
  vi.unstubAllEnvs()
})

async function open() {
  const doc = getYDoc('notes/one')
  await doc.whenInitialized
  doc.conns.set({ readyState: 1, send: vi.fn(), close: vi.fn() }, new Set())
  return doc
}

// Upstream removes the room immediately and destroys its Y.Doc when the
// persistence callback resolves. A new client can arrive in between.
function close(doc: WSSharedDoc) {
  doc.conns.clear()
  const adapter = getPersistence() as { writeState: (name: string, doc: WSSharedDoc) => Promise<void> }
  const done = adapter.writeState(doc.name, doc).then(() => doc.destroy())
  docs.delete(doc.name)
  return done
}

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function delayedWrite() {
  const initial = new Y.Doc()
  persisted = Buffer.from(Y.encodeStateAsUpdate(initial))
  initial.destroy()
  const first = signal()
  const started = signal()
  vi.mocked(flushRoomState).mockImplementation(async (_id, doc) => {
    const snapshot = Y.encodeStateAsUpdate(doc)
    started.resolve()
    await first.promise
    persisted = Buffer.from(snapshot)
    return flushed
  })
  const doc = await open()
  const text = doc.getText('content')
  doc.transact(() => text.insert(0, 'one'), actor)
  await started.promise
  return { doc, text, release: first.resolve }
}

it('opens a read-only session at the live revision while the last save is pending', async () => {
  const { doc, text, release } = await delayedWrite()
  const copy = new Y.Doc()
  try {
    doc.transact(() => text.insert(text.length, ' two'), actor)
    const session = await getCollabSessionData('reader', 'one')
    expect(session.locked).toBe(true)
    expect(session.initialContent).toBe('one two')
    Y.applyUpdate(copy, Buffer.from(session.initialState, 'base64url'))
    expect(copy.getText('content').toString()).toBe(session.initialContent)
    expect(Y.encodeStateVector(copy)).toEqual(Y.encodeStateVector(doc))
    expect(await server.readActiveState('one')).toEqual({ status: 'active', content: 'one two' })
  } finally {
    release()
    copy.destroy()
    await close(doc)
  }
})

it('does not acknowledge an edit that arrived during a browser checkpoint', async () => {
  const { doc, text, release } = await delayedWrite()
  try {
    const pending = server.checkpointForSync('one')
    expect(await server.readActiveState('one')).toMatchObject({ status: 'active', content: 'one' })
    doc.transact(() => text.insert(text.length, ' two'), actor)
    release()
    await expect(pending).rejects.toMatchObject({ status: 503 })
    await server.checkpointForSync('one')
    const saved = new Y.Doc()
    Y.applyUpdate(saved, persisted)
    expect(saved.getText('content').toString()).toBe('one two')
    saved.destroy()
  } finally {
    release()
    await close(doc)
  }
})

it('awaits the last edit and its actor before reloading a room', async () => {
  const { doc, text, release } = await delayedWrite()
  doc.transact(() => text.insert(text.length, ' two'), actor)
  const done = close(doc)
  const reconnect = open()
  await Promise.resolve()
  release()
  await done
  const next = await reconnect
  expect(next.getText('content').toString()).toBe('one two')
  expect(flushRoomState).toHaveBeenCalledTimes(2)
  const [, , actors, edits, options] = vi.mocked(flushRoomState).mock.calls[1]
  expect(actors).toMatchObject([actor])
  expect(edits).toMatchObject([{ newText: ' two' }])
  expect(options?.forceVersion).toBe(true)
  await close(next)
})

it('bounds waits for a stuck final save without abandoning edits or reading a stale copy', async () => {
  const { doc, release } = await delayedWrite()
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const done = close(doc)
  try {
    const timed = Promise.allSettled([
      server.readActiveState('one'),
      checkpointCollabNotes('workspace', ['one']),
      applyRefRewriteToActiveCollabDoc({
        actor, noteId: 'one', expectedContent: 'one',
        replacements: [{ from: 0, oldText: 'one', newText: 'late', to: 3 }],
      }),
    ])
    await vi.advanceTimersByTimeAsync(15_000)
    release()
    for (const result of await timed) {
      expect(result).toMatchObject({ status: 'rejected', reason: { status: 503 } })
    }
  } finally {
    release()
    await done
    vi.useRealTimers()
    warn.mockRestore()
  }
  const fresh = await open()
  expect(fresh.getText('content').toString()).toBe('one')
  await close(fresh)
})

it('includes typing received during a checkpoint in the durable result', async () => {
  const { doc, text, release } = await delayedWrite()
  const saved = checkpointCollabNotes('workspace', ['one'])
  try {
    await new Promise(resolve => setTimeout(resolve, 0))
    doc.transact(() => text.insert(text.length, ' two'), actor)
    release()
    await saved
    const snapshot = new Y.Doc()
    Y.applyUpdate(snapshot, persisted)
    expect(snapshot.getText('content').toString()).toBe('one two')
    snapshot.destroy()
  } finally {
    release()
    await close(doc)
  }
})

function openConnection(check: () => Promise<boolean>) {
  const socket = Object.assign(Object.create(WebSocket.prototype) as WebSocket, {
    close: vi.fn(), pause: vi.fn(), resume: vi.fn(), terminate: vi.fn(),
  })
  const identity = { noteId: 'one', workspaceId: 'workspace', userId: 'alice' }
  return { socket, connection: new RoomConnection(socket, identity, check) }
}

it.each(['close', 'error', 'revoked'])('drains frames in order unless access was revoked (%s)', async reason => {
  const gate = signal()
  const check = vi.fn(async () => { await gate.promise; return true })
  const { socket, connection } = openConnection(check)
  const seen: string[] = []
  connection.on('message', frame => seen.push(frame))
  const closed = new Promise<void>(resolve => connection.once('close', resolve))
  socket.emit('message', 'first')
  socket.emit('message', 'second')
  await Promise.resolve()
  expect(check).toHaveBeenCalledTimes(1)
  if (reason === 'revoked') connection.revoke()
  if (reason === 'error') {
    socket.emit('error', new Error('Transport disconnected'))
    expect(socket.terminate).toHaveBeenCalledOnce()
  }
  socket.emit('close')
  gate.resolve()
  await closed
  expect(seen).toEqual(reason === 'revoked' ? [] : ['first', 'second'])
})

it('keeps editors connected for a read checkpoint and ends input on a confirmed lock or trash checkpoint', async () => {
  const { doc, release } = await delayedWrite()
  const { socket, connection } = openConnection(async () => true)
  const receive = vi.fn()
  connection.on('message', receive)
  doc.conns.set(connection, new Set())
  try {
    release()
    await checkpointCollabNotes('workspace', ['one'])
    expect(socket.close).not.toHaveBeenCalled()
    const received = new Promise(resolve => connection.once('message', resolve))
    socket.emit('message', 'allowed')
    await received
    await checkpointCollabNotes('workspace', ['one'], { closeEditors: true })
    expect(socket.close).toHaveBeenCalledWith(4001, 'Access changed')
    socket.emit('message', 'late')
    expect(receive).toHaveBeenCalledExactlyOnceWith('allowed')
  } finally {
    await close(doc)
  }
})

it('queues a matching rewrite behind an active save', async () => {
  const { doc, release } = await delayedWrite()
  const pending = applyRefRewriteToActiveCollabDoc({
    noteId: 'one', actor, expectedContent: 'one',
    replacements: [{ from: 0, to: 3, oldText: 'one', newText: 'two' }],
  })
  await Promise.resolve()
  release()
  expect(await pending).toEqual({ status: 'applied' })
  expect(doc.getText('content').toString()).toBe('two')
  await close(doc)
})

it('keeps the final edits through a temporary write failure', async () => {
  const { doc, text, release } = await delayedWrite()
  doc.transact(() => text.insert(text.length, ' more'), actor)
  vi.mocked(flushRoomState).mockRejectedValueOnce(new Error('Busy'))
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const done = close(doc)
    release()
    await done
    const reopened = await open()
    expect(reopened.getText('content').toString()).toBe('one more')
    expect(flushRoomState).toHaveBeenCalledTimes(3)
    expect(logged).toHaveBeenCalledOnce()
    await close(reopened)
  } finally {
    logged.mockRestore()
  }
})

it('evicts a rejected room before the last socket finishes closing', async () => {
  const { doc, release } = await delayedWrite()
  vi.mocked(flushRoomState).mockResolvedValueOnce({ changed: false, versionId: null, rejected: true })
  const save = applyRefRewriteToActiveCollabDoc({
    noteId: 'one', actor, expectedContent: 'one',
    replacements: [{ from: 0, to: 3, oldText: 'one', newText: 'uncommitted' }],
  })
  release()
  expect(await save).toEqual({ status: 'conflict' })
  const next = await open()
  expect(next).not.toBe(doc)
  expect(next.getText('content').toString()).toBe('one')
  expect(doc.conns.size).toBe(0)
  await close(next)
})

it.each([false, true])('rejects suspended accounts and evicts abandoned sockets (suspended = %s)', async suspended => {
  if (suspended) vi.mocked(roomEditors).mockResolvedValueOnce(new Map())
  const doc = new Y.Doc()
  persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  const socket = new Socket()
  const request = new IncomingMessage(socket)
  request.headers.origin = 'http://test.invalid'
  const token = issueCollabToken({ userId: 'user', room: 'notes/one', noteId: 'one', access: 'write' })
  request.url = '/notes/one?token=' + token
  const upgrade = vi.spyOn(WebSocketServer.prototype, 'handleUpgrade').mockImplementation(() => { socket.destroy() })
  try {
    await server.handleUpgrade(request, socket, Buffer.alloc(0))
    expect(upgrade).toHaveBeenCalledTimes(suspended ? 0 : 1)
    expect(docs.has('notes/one')).toBe(false)
  } finally {
    socket.destroy()
    upgrade.mockRestore()
  }
})

it('retries the same live rewrite after a storage error without applying it twice', async () => {
  const { doc, release } = await delayedWrite()
  const input = {
    noteId: 'one', actor, expectedContent: 'one',
    replacements: [{ from: 3, to: 3, oldText: '', newText: ' two' }],
  }
  vi.mocked(flushRoomState).mockRejectedValueOnce(new Error('Busy'))
  const save = applyRefRewriteToActiveCollabDoc(input)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    release()
    await expect(save).rejects.toThrow('Busy')
    expect(await applyRefRewriteToActiveCollabDoc(input)).toEqual({ status: 'applied' })
    expect(doc.getText('content').toString()).toBe('one two')
    expect(flushRoomState).toHaveBeenCalledTimes(3)
    await close(doc)
  } finally {
    logged.mockRestore()
  }
})

it('serializes a write to an unopened note with the first reader', async () => {
  const prior = new Y.Doc()
  prior.getText('content').insert(0, 'one')
  persisted = Buffer.from(Y.encodeStateAsUpdate(prior))
  prior.destroy()
  const loading = signal()
  vi.mocked(loadOrCreateDocState).mockImplementationOnce(async () => {
    await loading.promise
    return persisted
  })
  vi.mocked(flushRoomState).mockImplementation(async (_id, doc) => {
    persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
    return flushed
  })
  const save = applyRefRewriteToActiveCollabDoc({
    noteId: 'one', actor, expectedContent: 'one',
    replacements: [{ from: 0, to: 3, oldText: 'one', newText: 'two' }],
  })
  await Promise.resolve()
  const opened = open()
  loading.resolve()
  const doc = await opened
  expect(await save).toEqual({ status: 'applied' })
  expect(doc.getText('content').toString()).toBe('two')
  expect(loadOrCreateDocState).toHaveBeenCalledTimes(1)
  await close(doc)
})

it('releases a temporary room after a server-only write, including a retry on stale input', async () => {
  const doc = new Y.Doc()
  doc.getText('content').insert(0, 'hello')
  persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  vi.mocked(flushRoomState).mockImplementation(async (_id, doc) => {
    persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
    return flushed
  })
  const input = {
    noteId: 'one', actor, expectedContent: 'hello',
    replacements: [{ from: 5, to: 5, oldText: '', newText: '!' }],
  }
  expect(await applyRefRewriteToActiveCollabDoc(input)).toEqual({ status: 'applied' })
  expect(docs.size).toBe(0)
  expect(await applyRefRewriteToActiveCollabDoc(input)).toEqual({ status: 'applied' })
  expect(docs.size).toBe(0)
  expect(flushRoomState).toHaveBeenCalledOnce()
  expect((await open()).getText('content').toString()).toBe('hello!')
})

it('does not leak a rejected server-only edit into the next room', async () => {
  const doc = new Y.Doc()
  persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  vi.mocked(flushRoomState).mockResolvedValue({ changed: false, versionId: null, rejected: true })
  const save = applyRefRewriteToActiveCollabDoc({
    noteId: 'one', actor, expectedContent: '',
    replacements: [{ from: 0, to: 0, oldText: '', newText: 'stale' }],
  })
  expect(await save).toEqual({ status: 'conflict' })
  expect(docs.size).toBe(0)
  expect((await open()).getText('content').toString()).toBe('')
})

it('closes an invalid room request without letting a decode error escape the upgrade handler', async () => {
  const socket = new Socket()
  socket.on('error', () => {})
  const request = new IncomingMessage(socket)
  request.headers.origin = 'http://test.invalid'
  request.url = '/notes/incomplete%'
  await expect(server.handleUpgrade(request, socket, Buffer.alloc(0))).resolves.toBeUndefined()
  expect(socket.destroyed).toBe(true)
})

it('shares agent presence with the open room without a second HTTP request', async () => {
  const doc = new Y.Doc()
  persisted = Buffer.from(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  const opened = await open()
  const presence = {
    agentId: 'assistant', instanceId: null, name: 'Assistant', status: 'editing', summary: null,
    workspaceId: 'w', noteId: 'one', selection: { anchor: 0, head: 0 },
    updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No HTTP server'))
  try {
    expect(await upsertActiveCollabAgentPresence(presence)).toEqual({ status: 'applied' })
    expect(await listActiveCollabAgentPresence('one')).toEqual([presence])
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    fetch.mockRestore()
    await close(opened)
  }
})
