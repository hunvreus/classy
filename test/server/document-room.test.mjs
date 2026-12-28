import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as encoding from 'lib0/encoding'
import { writeUpdate } from 'y-protocols/sync'
import * as Y from 'yjs'
import { roomEditors } from '@/server/collab/access'
import { Document, confirmRewrite } from '../../apps/worker/src/product/document'
import { flushRoomState, loadOrCreateDocState } from '@/server/collab/state'
import { rewriteStoredSource } from '@/server/refs/rewrite'

const directory = vi.hoisted(() => vi.fn())
vi.mock('@/server/refs/rewrite', () => ({ rewriteStoredSource: vi.fn() }))
vi.mock('../../apps/worker/src/product/bindings', () => ({
  bindings: {
    DIRECTORY: { prepare: query => ({ bind: file => ({ run: () => directory(query, file) }) }) },
    EDITOR_ACCESS: { getByName: () => ({ check: roomEditors }) },
  },
}))
vi.mock('@/server/collab/access', async load => ({
  ...await load(),
  roomEditors: vi.fn(async (_note, users) => new Map([...users].map(id => [id, 'workspace']))),
}))
vi.mock('@/server/collab/state', async load => ({
  ...await load(), flushRoomState: vi.fn(), loadOrCreateDocState: vi.fn(),
}))

let db
let room
let socket
let ctx
let alarm
const state = text => {
  const doc = new Y.Doc()
  doc.getText('content').insert(0, text)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  socket = peer('alice')
  alarm = vi.fn()
  const storage = new Map()
  ctx = {
    storage: {
      sql: { exec: (query, ...args) => {
        const rows = db.prepare(query).all(...args)
        return { toArray: () => rows }
      } },
      getAlarm: async () => null,
      setAlarm: alarm,
      get: async key => storage.get(key),
      put: async (key, value) => storage.set(key, value),
      delete: async key => storage.delete(key),
      transactionSync: fn => fn(),
    },
    getWebSockets: () => [socket],
    waitUntil: vi.fn(),
  }
  room = new Document(ctx)
  loadOrCreateDocState.mockResolvedValue(state('authoritative'))
  db.prepare('insert into live values (1, ?, ?, ?)').run('note', state('pending'), JSON.stringify({ actor: {}, edit: {} }))
})
afterEach(() => { db.close(); vi.restoreAllMocks(); vi.resetAllMocks() })

async function read() {
  const response = await room.fetch(new Request('https://internal/internal/state/note'))
  return (await response.json()).content
}

function peer(userId) {
  let info = { noteId: 'note', userId }
  return {
    readyState: 1, send: vi.fn(), close: vi.fn(function () { this.readyState = 2 }),
    deserializeAttachment: () => info, serializeAttachment: value => { info = value },
  }
}

function update(text) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  writeUpdate(encoder, state(text))
  return encoding.toUint8Array(encoder).buffer
}

it('bounds edit history before logging and preserves full text and edit order across a restart', async () => {
  db.exec('delete from live')
  const body = 'a'.repeat(1_250_000)
  const paste = 'b'.repeat(820_000)
  const client = new Y.Doc()
  const text = client.getText('content')
  text.insert(0, body)
  loadOrCreateDocState.mockResolvedValue(Y.encodeStateAsUpdate(client))
  async function change(apply) {
    const vector = Y.encodeStateVector(client)
    client.transact(apply)
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    writeUpdate(encoder, Y.encodeStateAsUpdate(client, vector))
    await room.webSocketMessage(socket, encoding.toUint8Array(encoder).buffer)
  }
  await change(() => { text.delete(0, body.length); text.insert(0, paste) })
  await change(() => text.insert(paste.length, '!'))
  client.destroy()
  const logged = JSON.parse(db.prepare('select change from live where id = 1').get().change).edit
  expect(logged.oldText.length).toBe(64_000)
  expect(logged.newText.length).toBe(64_000)
  expect(logged).toMatchObject({ truncated: true, fromPos: 0, toPos: body.length })
  flushRoomState.mockResolvedValue({ changed: true })
  room = new Document(ctx)
  await room.alarm()
  const [, doc, , edits] = flushRoomState.mock.calls[0]
  expect(doc.getText('content').toString() === paste + '!').toBe(true)
  expect(edits[0].sequence).toBeLessThan(edits[1].sequence)
  expect(edits[1]).toMatchObject({ truncated: false, newText: '!' })
})

it.each([true, false])('keeps accepted edits through hibernation and blocks revoked peers even if silent (sender = %s)', async sender => {
  db.exec('delete from live')
  loadOrCreateDocState.mockResolvedValue(state(''))
  const bob = peer('bob')
  ctx.getWebSockets = () => [socket, bob]
  await room.webSocketMessage(bob, update('before'))
  expect(socket.send).toHaveBeenCalledTimes(1)
  expect(roomEditors).toHaveBeenCalledTimes(1)
  expect(await read()).toBe('before')

  // Skip the invalidation to simulate a failed notification.
  roomEditors.mockResolvedValueOnce(new Map([['alice', 'workspace']]))
  bob.send.mockClear()
  await room.webSocketMessage(sender ? bob : socket, update('after'))
  expect(bob.close).toHaveBeenCalledWith(4001, 'Access changed')
  expect(socket.close).not.toHaveBeenCalled()
  expect(bob.send).not.toHaveBeenCalled()

  room = new Document(ctx)
  flushRoomState.mockResolvedValue({ changed: true })
  await room.alarm()
  const [, doc, actors] = flushRoomState.mock.calls[0]
  const text = doc.getText('content').toString()
  expect(text).toContain('before')
  expect(text.includes('after')).toBe(!sender)
  expect(actors.map(actor => actor.userId)).toEqual(sender ? ['bob'] : ['bob', 'alice'])
})

it('shares a read only among frames queued before it starts and takes a fresh snapshot for later traffic', async () => {
  let finish
  const first = new Promise(resolve => { finish = resolve })
  let started
  const checking = new Promise(resolve => { started = resolve })
  roomEditors.mockImplementationOnce(() => { started(); return first }).mockResolvedValueOnce(new Map())
  const one = room.webSocketMessage(socket, update('A'))
  const two = room.webSocketMessage(socket, update('B'))
  await checking
  const late = room.webSocketMessage(socket, update('C'))
  finish(new Map([['alice', 'workspace']]))
  await Promise.all([one, two, late])
  expect(roomEditors).toHaveBeenCalledTimes(2)
  expect(socket.close).toHaveBeenCalledWith(4001, 'Access changed')
  expect(socket.send).toHaveBeenCalledTimes(2)
  const text = await read()
  expect(text).toContain('A')
  expect(text).toContain('B')
  expect(text).not.toContain('C')
})

it('coalesces typing until a pause or the five-second limit while keeping a durable alarm', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  db.exec('delete from live')
  loadOrCreateDocState.mockResolvedValue(state(''))
  flushRoomState.mockResolvedValue({ changed: true })
  const clock = vi.spyOn(Date, 'now')
  const type = async ms => {
    clock.mockReturnValue(ms)
    await room.webSocketMessage(socket, update('a'))
  }
  await type(0)
  await type(1000)
  expect(alarm).toHaveBeenCalledExactlyOnceWith(1500)
  expect(db.prepare('select count(*) as n from live where id > 0').get().n).toBe(2)
  clock.mockReturnValue(1500)
  await room.alarm()
  expect(alarm).toHaveBeenLastCalledWith(2500)
  expect(flushRoomState).not.toHaveBeenCalled()
  for (const ms of [2000, 3000, 4000]) {
    await type(ms)
    clock.mockReturnValue(ms + 500)
    await room.alarm()
  }
  expect(alarm).toHaveBeenLastCalledWith(5000)
  await type(4900)
  clock.mockReturnValue(5000)
  await room.alarm()
  expect(flushRoomState).toHaveBeenCalledOnce()
  expect(flushRoomState.mock.calls[0][3]).toHaveLength(6)
  await type(5100)
  expect(alarm).toHaveBeenLastCalledWith(6600)
  clock.mockReturnValue(6600)
  await room.alarm()
  expect(flushRoomState).toHaveBeenCalledTimes(2)
})

it('spreads the first checkpoint while keeping full windows for continued typing', async () => {
  const clock = vi.spyOn(Date, 'now')
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  flushRoomState.mockResolvedValue({ changed: true })
  for (const ms of [0, 1000, 2000, 3000]) {
    clock.mockReturnValue(ms)
    await room.webSocketMessage(socket, update('a'))
  }
  await room.alarm()
  expect(alarm).toHaveBeenLastCalledWith(3250)
  clock.mockReturnValue(3250)
  await room.alarm()
  expect(flushRoomState).toHaveBeenCalledOnce()
  for (const ms of [3500, 4500, 5500, 6500, 7500]) {
    clock.mockReturnValue(ms)
    await room.webSocketMessage(socket, update('a'))
  }
  await room.alarm()
  expect(alarm).toHaveBeenLastCalledWith(8500)
  expect(flushRoomState).toHaveBeenCalledOnce()
})

it('echoes awareness heartbeats to a lone editor without checkpointing', async () => {
  const heartbeat = Uint8Array.of(1, 6, 1, 3, 1, 2, 123, 125)
  await room.webSocketMessage(socket, heartbeat.buffer)
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(heartbeat)
  expect(flushRoomState).not.toHaveBeenCalled()
})

it('discards forwarded cursor updates before reading the directory', async () => {
  const bob = peer('bob')
  ctx.getWebSockets = () => [socket, bob]
  const cursor = Uint8Array.of(1, 6, 1, 3, 1, 2, 123, 125)
  await room.webSocketMessage(socket, cursor.buffer)
  expect(bob.send).toHaveBeenCalledExactlyOnceWith(cursor)
  await room.webSocketMessage(bob, cursor.buffer)
  expect(roomEditors).toHaveBeenCalledOnce()
  expect(bob.deserializeAttachment().client).toBeUndefined()
  expect(socket.send).toHaveBeenCalledOnce()

  await room.webSocketMessage(bob, Uint8Array.of(1, 6, 1, 4, 1, 2, 123, 125).buffer)
  expect(roomEditors).toHaveBeenCalledTimes(2)
  expect(bob.deserializeAttachment().client).toBe(4)
})

it('closes the sender on a directory error without accepting or discarding changes', async () => {
  roomEditors.mockRejectedValueOnce(new Error('Unavailable'))
  await room.webSocketMessage(socket, update('late'))
  expect(socket.close).toHaveBeenCalledWith(1011, 'Access check unavailable')
  expect(socket.send).not.toHaveBeenCalled()
  expect(await read()).toBe('pending')
})

it('provides matching live text and Yjs state to readers without forcing a checkpoint', async () => {
  const response = await room.fetch(new Request('https://internal/internal/state/note', {
    method: 'POST', body: JSON.stringify({ includeState: true }),
  }))
  const { content, initialState } = await response.json()
  expect(content).toBe('pending')
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Buffer.from(initialState, 'base64url'))
  expect(copy.getText('content').toString()).toBe(content)
  copy.destroy()
  expect(flushRoomState).not.toHaveBeenCalled()
})

it('drops an explicitly rejected event without serving it to future clients', async () => {
  flushRoomState.mockResolvedValue({ changed: false, versionId: null, rejected: true })
  await room.alarm()
  ctx.getWebSockets = () => [peer('fresh')]
  expect(await read()).toBe('authoritative')
  expect(socket.close).toHaveBeenCalledWith(4001, 'Access changed')
})

it('closes editors only after confirming a successful lock or trash checkpoint', async () => {
  const save = closeEditors => room.fetch(new Request('https://internal/internal/checkpoint/note', {
    method: 'POST', body: JSON.stringify({ closeEditors }),
  }))
  flushRoomState.mockRejectedValueOnce(new Error('Busy')).mockResolvedValueOnce({ changed: true })
  await expect(save(true)).rejects.toThrow('Busy')
  expect(socket.close).not.toHaveBeenCalled()
  expect((await save(false)).status).toBe(204)
  expect(socket.close).not.toHaveBeenCalled()
  expect((await save(true)).status).toBe(204)
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(4001, 'Access changed')
})

it('preserves the event log on transient storage failures and retries it', async () => {
  flushRoomState.mockRejectedValueOnce(new Error('Write unavailable')).mockResolvedValueOnce({ changed: true, versionId: null })
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const now = Date.now()
  await room.alarm()
  expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'Write unavailable' }))
  expect(alarm).toHaveBeenCalledWith(expect.any(Number))
  expect(alarm.mock.calls[0][0]).toBeGreaterThanOrEqual(now + 15_000)
  expect(db.prepare('select id from live').all()).toEqual([{ id: 1 }])
  await room.alarm()
  expect(db.prepare('select id from live').all()).toEqual([{ id: 0 }])
  expect(await read()).toBe('pending')
})

it('answers a clean close before waiting for the last checkpoint', async () => {
  socket.readyState = 2
  flushRoomState.mockResolvedValue({ changed: true })
  const closed = room.webSocketClose(socket, 1000, 'leaving')
  expect(socket.close).toHaveBeenCalledExactlyOnceWith(1000, 'leaving')
  await closed
  expect(flushRoomState).toHaveBeenCalledOnce()
})

it('clears the room index once when multiple peers disconnect together', async () => {
  ctx.getWebSockets = () => []
  flushRoomState.mockResolvedValue({ changed: true })
  await Promise.all([room.webSocketClose(socket, 1000, ''), room.webSocketClose(peer('bob'), 1000, ''), room.webSocketError(socket)])
  expect(flushRoomState).toHaveBeenCalledOnce()
  expect(directory).toHaveBeenCalledExactlyOnceWith('DELETE FROM connected_documents WHERE note_id = ?', 'note')
})

it('retains a disconnected room in the index until its last edit is safely checkpointed', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const busy = new Error('Busy')
  flushRoomState.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValueOnce({ changed: true })
  socket.readyState = 3
  await room.webSocketClose(socket, 1006, '')
  ctx.getWebSockets = () => []
  room = new Document(ctx)
  await room.alarm()
  expect(alarm).toHaveBeenCalledTimes(2)
  expect(directory).not.toHaveBeenCalled()
  expect(await read()).toBe('pending')
  await room.alarm()
  expect(directory).toHaveBeenCalledWith('DELETE FROM connected_documents WHERE note_id = ?', 'note')
  expect(db.prepare('select id from live').all()).toEqual([])
  expect(await read()).toBeUndefined()
  ctx.getWebSockets = () => [{ readyState: 1 }]
  expect(await read()).toBe('authoritative')
})

it('retries failed index removal after hibernation without checkpointing twice', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  flushRoomState.mockResolvedValue({ changed: true })
  directory.mockRejectedValueOnce(new Error('Busy'))
  ctx.getWebSockets = () => []
  await room.webSocketClose(socket, 1000, '')
  expect(alarm).toHaveBeenCalledOnce()
  room = new Document(ctx)
  await room.alarm()
  await room.alarm()
  expect(directory).toHaveBeenCalledTimes(2)
  expect(flushRoomState).toHaveBeenCalledOnce()
})

it('keeps a reconnected room registered when a delayed disconnect retry fires', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  flushRoomState.mockRejectedValueOnce(new Error('Busy')).mockResolvedValueOnce({ changed: true })
  ctx.getWebSockets = () => []
  await room.webSocketClose(socket, 1000, '')
  const replacement = peer('alice')
  ctx.getWebSockets = () => [replacement]
  await room.alarm()
  expect(directory).not.toHaveBeenCalled()
  expect(await read()).toBe('pending')
  ctx.getWebSockets = () => []
  await room.webSocketClose(replacement, 1000, '')
  expect(directory).toHaveBeenCalledOnce()
  expect(db.prepare('select id from live').all()).toEqual([])
})

it('does not serve clean idle state from a previous Worker instance', async () => {
  db.exec('update live set id = 0, change = null')
  ctx.getWebSockets = () => []
  const response = await room.fetch(new Request('https://internal/internal/state/note'))
  expect(await response.json()).toEqual({ status: 'inactive' })
  expect(loadOrCreateDocState).not.toHaveBeenCalled()
  ctx.getWebSockets = () => [socket]
  expect(await read()).toBe('authoritative')
})

it('keeps the room available to incoming rewrites while updating links in another room', async () => {
  let finish
  const rewritten = new Promise(resolve => { finish = resolve })
  flushRoomState.mockImplementationOnce(async (_file, _doc, _actors, _edits, options) => {
    options.deferRewrite(async () => finish(await read()))
    return { changed: true, versionId: 'v' }
  })
  await room.alarm()
  await expect(rewritten).resolves.toBe('pending')
})

function edit(userId = 'alice', newText = '!', repair = {}) {
  return room.fetch(new Request('https://internal/internal/rewrite/note', {
    method: 'POST',
    body: JSON.stringify({
      ...repair, noteId: 'note', actor: { kind: 'user', userId }, expectedContent: 'pending',
      replacements: [{ from: 7, to: 7, oldText: '', newText }],
    }),
  }))
}

it('serializes idle link repairs with the stored revision and lease, keeping pending room edits live', async () => {
  ctx.getWebSockets = () => []
  const source = { name: 'Link', updatedAt: 'now' }
  flushRoomState.mockResolvedValue({ changed: true, versionId: 'v' })
  expect(await (await edit('alice', '!', { source })).json()).toBe('applied')
  expect(rewriteStoredSource).not.toHaveBeenCalled()
  const lease = { id: 'refs.rename:target', lockedBy: 'worker', attempts: 1 }
  rewriteStoredSource.mockResolvedValue('conflict')
  expect(await (await edit('alice', '?', { source, lease })).json()).toBe('conflict')
  expect(rewriteStoredSource).toHaveBeenCalledWith(expect.objectContaining({ source, lease, expectedContent: 'pending' }))
  expect(flushRoomState).toHaveBeenCalledOnce()
})

it('serializes competing rewrites through the document even with no connected editors', async () => {
  ctx.getWebSockets = () => []
  db.exec('delete from live')
  loadOrCreateDocState.mockResolvedValue(state('pending'))
  flushRoomState.mockImplementation(async (_file, doc) => {
    loadOrCreateDocState.mockResolvedValue(Y.encodeStateAsUpdate(doc))
    return { changed: true, versionId: 'v' }
  })
  const [first, second] = await Promise.all([edit(), edit('bob', '?')])
  expect(await first.json()).toBe('applied')
  expect(await second.json()).toBe('conflict')
  expect(flushRoomState).toHaveBeenCalledOnce()
  ctx.getWebSockets = () => [socket]
  expect(await read()).toBe('pending!')
})

it('refuses a revoked rewrite actor even when an authorized editor has pending work', async () => {
  roomEditors.mockResolvedValueOnce(new Map([['alice', 'workspace']]))
  expect(await (await edit('bob')).json()).toBe('conflict')
  expect(await read()).toBe('pending')
  expect(flushRoomState).not.toHaveBeenCalled()
  expect(socket.close).not.toHaveBeenCalled()
})

it('does not serve an in-memory edit if the log could not schedule its flush', async () => {
  alarm.mockRejectedValueOnce(new Error('Cannot schedule'))
  await expect(edit()).rejects.toThrow('Cannot schedule')
  expect(await read()).toBe('pending')
  expect(socket.send).not.toHaveBeenCalled()
  expect(flushRoomState).not.toHaveBeenCalled()
})

it('recovers a transient checkpoint failure before acknowledging the write', async () => {
  flushRoomState.mockRejectedValueOnce(new Error('Busy')).mockResolvedValueOnce({ changed: true, versionId: 'v' })
  expect(await (await edit()).json()).toBe('applied')
  expect(await read()).toBe('pending!')
  expect(flushRoomState).toHaveBeenCalledTimes(2)
})

it('reports a pending checkpoint accurately and accepts an identical retry without inserting twice', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  flushRoomState.mockRejectedValueOnce(new Error('Busy')).mockRejectedValueOnce(new Error('Busy'))
    .mockResolvedValueOnce({ changed: true, versionId: 'v' })
  const outcome = await (await edit()).json()
  expect(outcome).toBe('pending')
  expect(() => confirmRewrite(outcome)).toThrow(expect.objectContaining({ status: 503, code: 'checkpoint_pending' }))
  expect(db.prepare('select count(*) as n from live where id > 0').get().n).toBe(2)
  expect(await (await edit()).json()).toBe('applied')
  expect(await read()).toBe('pending!')
  expect(flushRoomState).toHaveBeenCalledTimes(3)
  log.mockRestore()
})

it('does not retry explicit rejection or acknowledge rejected text', async () => {
  flushRoomState.mockResolvedValue({ changed: false, rejected: true })
  expect(await (await edit()).json()).toBe('conflict')
  expect(flushRoomState).toHaveBeenCalledOnce()
  ctx.getWebSockets = () => [peer('fresh')]
  expect(await read()).toBe('authoritative')
})

it('exposes presence between agent requests even without an editor socket', async () => {
  const isolated = new Document({
    storage: {
      sql: { exec: (query, ...args) => {
        const rows = db.prepare(query).all(...args)
        return { toArray: () => rows }
      } },
      getAlarm: async () => 1,
    },
    getWebSockets: () => [],
  })
  const payload = {
    agentId: 'agent', instanceId: 'instance', noteId: 'note', status: 'waiting',
    name: 'Editor', updatedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }
  await isolated.fetch(new Request('https://internal/internal/presence/note', {
    method: 'POST', body: JSON.stringify(payload),
  }))
  const agents = await isolated.fetch(new Request('https://internal/internal/agents/note'))
  expect(await agents.json()).toEqual([payload])
  expect(loadOrCreateDocState).not.toHaveBeenCalled()
})
