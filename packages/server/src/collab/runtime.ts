import { toTextReplacement } from '@classy/contracts/merge'
import { config } from 'dotenv'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { createRequire } from 'node:module'

import { WebSocketServer } from 'ws'
import { docs, getYDoc, setContentInitializor, setPersistence, setupWSConnection, type WSSharedDoc } from 'y-websocket/bin/utils'
import type * as AwarenessProtocol from 'y-protocols/awareness'
import type * as Yjs from 'yjs'

import { currentPresence, nextPresenceUpdate } from '@/server/agents/selection'
import { agentAwareness } from './agent-awareness'
import {
  registerCollabHooks, type CollabAgentPresencePayload, type CollabInvalidationPayload, type Rewrite,
} from './invalidation'
import { normalizeOrigin } from '@/server/http/origin'
import { collabHttp } from './http'
import type { Checkpoint } from './protocol'
import { getNoteIdFromRoom, getRoomName } from '@/server/collab/room'
import { RoomWriter } from './writer'
import { readRoomState } from './snapshot'
import { prepareRewrite } from './rewrite'
import { applyStateUpdate, loadOrCreateDocState, setYjsRuntime } from '@/server/collab/state'
import { verifyCollabToken } from '@/server/collab/token'
import { ApiError } from '@/server/api-error'
import { canRewrite, roomEditors } from './access'
import { RoomConnection } from './connection'
import type { VersionActorInput } from '@/server/workspace/history'
import { versionEdit } from '@/server/workspace/version-attribution'

const require = createRequire(import.meta.url)
const awarenessProtocol = require('y-protocols/awareness') as typeof AwarenessProtocol
const Y = require('yjs') as typeof Yjs

config({ path: ['.env.local', '.env'] })
setYjsRuntime(Y)
const host = process.env.COLLAB_WS_HOST ?? '127.0.0.1'
const port = Number(process.env.COLLAB_WS_PORT ?? '1234')
const flushDebounceMs = Number(process.env.COLLAB_FLUSH_DEBOUNCE_MS ?? '2000')
const flushMaxIntervalMs = Number(process.env.COLLAB_FLUSH_MAX_INTERVAL_MS ?? '30000')

type RoomDoc = WSSharedDoc & { awareness: AwarenessProtocol.Awareness }
type AgentPresenceState = {
  clientId: number
  clock: number
  expiresTimer: ReturnType<typeof setTimeout> | null
  payload: CollabAgentPresencePayload
}

const participants = new WeakMap<RoomDoc, number>()
const writers = new WeakMap<RoomDoc, RoomWriter>()
const closing = new Map<string, Promise<void>>()
const rewrites = new Map<string, Promise<void>>()
const connections = new Set<RoomConnection>()
const agentPresenceByKey = new Map<string, AgentPresenceState>()
let nextAgentAwarenessClientId = 2_000_000_000
let nextEditSequence = 1
let shutdownStarted = false

// Only the caller has a deadline. The closing writer owns the last copy
// of pending edits and must keep retrying if storage is temporarily down.
async function waitForSave<T>(pending: Promise<T> | undefined, timeout = 10_000) {
  if (!pending) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(503, 'Document is still saving. Retry the change.')), timeout)
  })
  try {
    return await Promise.race([pending, stalled])
  } finally {
    clearTimeout(timer)
  }
}

setContentInitializor(async (doc) => {
  const sharedDoc = doc as RoomDoc
  const noteId = getNoteIdFromRoom(sharedDoc.name)

  if (!noteId) {
    return
  }

  // y-websocket removes a disconnected room from docs before its
  // asynchronous writeState has finished.
  await waitForSave(closing.get(sharedDoc.name))
  const state = await loadOrCreateDocState(noteId)
  await applyStateUpdate(sharedDoc, state)
  attachDocListener(sharedDoc, noteId)
})

setPersistence({
  bindState() {},
  writeState(name, doc) {
    const writer = writers.get(doc as RoomDoc)
    if (!writer) return Promise.resolve()
    const saved = finishRoom(name, writer).finally(() => {
      if (closing.get(name) === saved) closing.delete(name)
    })
    closing.set(name, saved)
    return saved
  },
  provider: null,
})

// Upstream destroys the document once writeState resolves. Keep the only
// copy of any unsaved edits alive during temporary storage failures.
async function finishRoom(name: string, writer: RoomWriter) {
  let delay = 250
  for (;;) {
    try {
      await writer.flush('close')
      return
    } catch (error) {
      console.error('[collab-ws] final flush failed, retrying', { name, error })
      await new Promise(resolve => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, 30_000)
    }
  }
}

async function activeRoom(name: string) {
  await waitForSave(closing.get(name))
  const doc = docs.get(name) as RoomDoc | undefined
  if (!doc) return
  await doc.whenInitialized
  if (docs.get(name) === doc && (doc.conns.size || participants.get(doc))) return doc
  await waitForSave(closing.get(name))
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })
const operations = {
  rewrite: applyRefRewrite,
  checkpoint: checkpointRooms,
  state: readActiveState,
  async presence(input: CollabAgentPresencePayload) { return { status: applyAgentPresence(input) } },
  async agents(noteId: string) { return listActiveAgentPresence(noteId) },
}

registerCollabHooks({
  ...operations,
  async invalidate(input) { invalidateConnections(input) },
})

const server = http.createServer(collabHttp({
  ...operations,
  invalidate: invalidateConnections,
  metrics: () => ({
    activeDocs: docs.size,
    agentPresence: agentPresenceByKey.size,
    connections: connections.size,
  }),
}))

server.on('upgrade', (request, socket, head) => {
  void handleUpgrade(request, socket, head).catch(() => socket.destroy())
})

export async function handleUpgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer) {
  if (shutdownStarted || !isAllowedUpgradeOrigin(request)) {
    rejectUpgrade(socket)
    return
  }

  const url = URL.parse(request.url ?? '/', 'http://localhost')
  if (!url) return rejectUpgrade(socket)
  let room: string
  try {
    room = decodeURIComponent(url.pathname.slice(1))
  } catch {
    return rejectUpgrade(socket)
  }
  const payload = verifyCollabToken(url.searchParams.get('token') ?? '')
  const noteId = getNoteIdFromRoom(room)

  if (!payload || payload.access !== 'write' || !noteId || payload.room !== room || payload.noteId !== noteId) {
    rejectUpgrade(socket)
    return
  }

  if (socket.destroyed) return
  try {
    const upgraded = await withRoom(room, async doc => {
      const workspaceId = (await roomEditors(noteId, [payload.userId])).get(payload.userId)
      if (!workspaceId || shutdownStarted || socket.destroyed || docs.get(room) !== doc) return false
      wss.handleUpgrade(request, socket, head, ws => {
        const identity = { noteId, userId: payload.userId, workspaceId }
        const connection = new RoomConnection(ws, identity, async () =>
          (await checkEditors(doc, noteId, payload.userId)).has(payload.userId))
        connections.add(connection)
        connection.once('close', () => connections.delete(connection))
        setupWSConnection(connection, request, { docName: room })
      })
      return true
    })
    if (!upgraded && !socket.destroyed) rejectUpgrade(socket)
  } catch (error) {
    console.error('[collab-ws] Failed to initialize room', { room, error })
    if (!socket.destroyed) rejectUpgrade(socket)
  }
}

// An HTTP writer and a joining socket must share one Y.Doc, including
// while it loads and before y-websocket has attached the first connection.
async function withRoom<T>(room: string, run: (doc: RoomDoc) => T | Promise<T>) {
  const doc = getYDoc(room) as RoomDoc
  participants.set(doc, (participants.get(doc) ?? 0) + 1)
  try {
    await doc.whenInitialized
    if (docs.get(room) === doc) return await run(doc)
  } finally {
    const remaining = (participants.get(doc) ?? 1) - 1
    participants.set(doc, remaining)
    // Temporary writers and aborted upgrades have no socket close callback.
    if (!remaining && !doc.conns.size && docs.get(room) === doc) {
      docs.delete(room)
      doc.destroy()
    }
  }
}

async function checkpointRooms({ noteIds, closeEditors }: Checkpoint) {
  for (const id of noteIds) {
    const room = getRoomName(id)
    if (!docs.has(room) && !closing.has(room)) continue
    const doc = await activeRoom(room)
    if (!doc) continue
    const writer = writers.get(doc)
    if (!writer) throw new Error('Document writer unavailable')
    const deadline = Date.now() + 10_000
    do {
      const remaining = deadline - Date.now()
      if (remaining <= 0 || !await waitForSave(writer.flush('write'), remaining)) {
        throw new Error('Document checkpoint rejected')
      }
    } while (writer.hasPendingEdits)
    if (closeEditors) {
      for (const socket of doc.conns.keys()) {
        if (socket instanceof RoomConnection) socket.revoke()
      }
    }
  }
}

async function checkEditors(doc: RoomDoc, noteId: string, sender?: string) {
  const peers = [...doc.conns.keys()].filter((peer): peer is RoomConnection => peer instanceof RoomConnection)
  const ids = peers.map(peer => peer.identity.userId)
  if (sender) ids.push(sender)
  const allowed = await roomEditors(noteId, ids)
  for (const peer of peers) {
    if (!allowed.has(peer.identity.userId)) peer.revoke()
  }
  return allowed
}

async function applyRefRewrite(payload: Rewrite) {
  const applied = await withRoom(getRoomName(payload.noteId), async doc => {
    const writer = writers.get(doc)
    if (!writer) return false
    const editors = await checkEditors(doc, payload.noteId, payload.actor.kind === 'user' ? payload.actor.userId : undefined)
    if (!await canRewrite(payload.noteId, payload.actor, editors, payload.lease) || docs.get(doc.name) !== doc) return false
    const text = doc.getText('content')
    const replacements = prepareRewrite(text.toString(), payload)
    if (!replacements) return false
    doc.transact(() => {
      for (const replacement of replacements) {
        text.delete(replacement.from, replacement.to - replacement.from)
        text.insert(replacement.from, replacement.newText)
      }
    }, actorFromPayload(payload))
    return writer.flush(doc.conns.size ? 'edit' : 'write')
  })
  return applied ? 'applied' as const : 'conflict' as const
}

export async function readActiveState(noteId: string, includeState = false) {
  const room = getRoomName(noteId)
  const doc = await activeRoom(room)
  if (!doc) return { status: 'inactive' as const }
  return readRoomState(doc, includeState)
}

export async function checkpointForSync(noteId: string) {
  const doc = await activeRoom(getRoomName(noteId))
  if (!doc) return
  // A newer edit can arrive during the checkpoint. Let the browser retry
  // instead of waiting indefinitely for collaborators to stop typing.
  const writer = writers.get(doc)
  if (!writer || !await waitForSave(writer.flush()) || writer.hasPendingEdits) {
    throw new ApiError(503, 'Document is still saving. Retry the change.')
  }
}

function applyAgentPresence(payload: CollabAgentPresencePayload) {
  const room = getRoomName(payload.noteId)
  const doc = docs.get(room) as RoomDoc | undefined
  if (!doc || (doc.conns?.size ?? 0) === 0) {
    return 'inactive' as const
  }

  const key = agentPresenceKey(room, payload.agentId, payload.instanceId ?? null)
  const state = agentPresenceByKey.get(key) ?? {
    clientId: allocateAgentAwarenessClientId(doc),
    clock: 0,
    expiresTimer: null,
    payload,
  }

  if (state.expiresTimer) {
    clearTimeout(state.expiresTimer)
  }

  state.clock += 1
  state.payload = payload
  state.expiresTimer = setTimeout(() => {
    if (state.payload !== payload) return
    if (Date.now() >= Date.parse(payload.expiresAt) || applyAgentPresence(currentPresence(payload)) === 'inactive') {
      removeAgentPresence(room, key)
    }
  }, Math.max(1, nextPresenceUpdate(payload) - Date.now()))
  state.expiresTimer.unref()
  agentPresenceByKey.set(key, state)
  writeAwarenessState(doc, state.clientId, state.clock, agentAwareness(doc, payload, Y.createRelativePositionFromTypeIndex))

  return 'applied' as const
}

function removeAgentPresence(room: string, key: string) {
  const state = agentPresenceByKey.get(key)
  if (!state) {
    return
  }

  if (state.expiresTimer) {
    clearTimeout(state.expiresTimer)
  }
  agentPresenceByKey.delete(key)

  const doc = docs.get(room) as RoomDoc | undefined
  if (!doc) {
    return
  }

  state.clock += 1
  writeAwarenessState(doc, state.clientId, state.clock, null)
}

function listActiveAgentPresence(noteId: string) {
  const room = getRoomName(noteId)
  const now = new Date().toISOString()
  return Array.from(agentPresenceByKey.entries())
    .filter(([key, state]) => key.startsWith(`${room}:`) && state.payload.expiresAt > now)
    .map(([, state]) => state.payload)
}

function writeAwarenessState(doc: RoomDoc, clientId: number, clock: number, state: Record<string, unknown> | null) {
  const states = new Map([[clientId, state]])
  const meta = new Map([[clientId, { clock, lastUpdated: Date.now() }]])
  const update = awarenessProtocol.encodeAwarenessUpdate(
    { states, meta } as AwarenessProtocol.Awareness,
    [clientId],
    states as Map<number, Record<string, unknown>>,
  )
  awarenessProtocol.applyAwarenessUpdate(doc.awareness, update, 'agent-presence')
}

function allocateAgentAwarenessClientId(doc: RoomDoc) {
  let clientId = nextAgentAwarenessClientId
  nextAgentAwarenessClientId += 1
  while (doc.awareness.getStates().has(clientId)) {
    clientId = nextAgentAwarenessClientId
    nextAgentAwarenessClientId += 1
  }
  return clientId
}

function agentPresenceKey(room: string, agentId: string, instanceId: string | null) {
  return `${room}:${agentId}:${instanceId ?? ''}`
}

server.listen(port, host, () => {
  console.log(`[collab-ws] listening on ws://${host}:${port}`)
})

function attachDocListener(doc: RoomDoc, noteId: string) {
  const writer = new RoomWriter(noteId, doc, {
    debounce: flushDebounceMs,
    maxInterval: flushMaxIntervalMs,
    rejected() {
      if (docs.get(doc.name) !== doc) return
      docs.delete(doc.name)
      // Upstream closes the final socket by deleting the room by name.
      // Detach it first so a late close cannot evict a replacement room.
      const sockets = [...doc.conns.keys()]
      doc.conns.clear()
      for (const socket of sockets) {
        if (socket instanceof RoomConnection) socket.revoke()
      }
      doc.destroy()
    },
    deferRewrite(rewrite) {
      const work = (rewrites.get(noteId) ?? Promise.resolve())
        .then(rewrite)
        .catch(error => console.error('[collab-ws] reference rewrite failed', { noteId, error }))
        .finally(() => {
          if (rewrites.get(noteId) === work) rewrites.delete(noteId)
        })
      rewrites.set(noteId, work)
    },
  })
  writers.set(doc, writer)
  const text = doc.getText('content')
  let before = text.toString()
  doc.on('beforeTransaction', () => { before = text.toString() })
  doc.on('update', (_update: Uint8Array, origin: unknown) => {
    const actor = resolveActorId(doc, origin)
    if (!actor) return
    const after = text.toString()
    writer.record(actor, before === after ? null : versionEdit(actor, toTextReplacement(before, after), nextEditSequence++))
  })
  doc.on('destroy', () => writer.clearTimers())
}

function resolveActorId(doc: RoomDoc, origin: unknown): VersionActorInput | null {
  const internalActor = versionActorFromUnknown(origin)
  if (internalActor) {
    return internalActor
  }

  if (origin instanceof RoomConnection) return userActor(origin.identity.userId)

  const userId = getSingleConnectedUser(doc)
  return userId ? userActor(userId) : null
}

function getSingleConnectedUser(doc: RoomDoc) {
  let userId: string | null = null
  for (const conn of doc.conns.keys()) {
    if (!(conn instanceof RoomConnection)) continue
    if (userId && userId !== conn.identity.userId) return null
    userId = conn.identity.userId
  }
  return userId
}

function invalidateConnections(payload: CollabInvalidationPayload) {
  const noteIds = new Set(payload.noteIds ?? [])
  const userIds = new Set(payload.userIds ?? [])
  let closed = 0

  for (const socket of connections) {
    const meta = socket.identity
    if (payload.workspaceId && meta.workspaceId !== payload.workspaceId) {
      continue
    }

    if (payload.noteIds && !noteIds.has(meta.noteId)) {
      continue
    }

    if (payload.userIds && !userIds.has(meta.userId)) {
      continue
    }

    socket.revoke()
    closed += 1
  }

  return closed
}

function isAllowedUpgradeOrigin(request: http.IncomingMessage) {
  const origin = readSingleHeader(request.headers.origin)
  if (!origin || origin === 'null') {
    return false
  }

  return allowedOrigins().has(origin)
}

function allowedOrigins() {
  const origins = new Set<string>()

  for (const value of commaSeparated(process.env.COLLAB_ALLOWED_ORIGINS)) {
    const origin = normalizeOrigin(value)
    if (origin) {
      origins.add(origin)
    }
  }

  const authOrigin = normalizeOrigin(process.env.BETTER_AUTH_URL)
  if (authOrigin) {
    origins.add(authOrigin)
  }

  const domain = process.env.CLASSY_DOMAIN?.trim()
  if (domain) {
    origins.add(`https://${domain}`)
  }

  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:3000')
    origins.add('http://127.0.0.1:3000')
  }

  return origins
}

function commaSeparated(value: string | undefined) {
  return value?.split(',').map((item) => item.trim()).filter(Boolean) ?? []
}

function readSingleHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null)
}

function rejectUpgrade(socket: { write: (value: string) => unknown; destroy: () => void }) {
  socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
  socket.destroy()
}

function actorFromPayload(payload: Rewrite): VersionActorInput {
  if (payload.actor.kind === 'agent') {
    return {
      kind: 'agent',
      agentId: payload.actor.agentId,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    }
  }

  return { ...userActor(payload.actor.userId), desktop: payload.actor.desktop }
}

function versionActorFromUnknown(value: unknown): VersionActorInput | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const candidate = value as Partial<VersionActorInput>
  const now = new Date().toISOString()
  if (candidate.kind === 'agent' && typeof candidate.agentId === 'string') {
    return {
      kind: 'agent',
      agentId: candidate.agentId,
      firstSeenAt: typeof candidate.firstSeenAt === 'string' ? candidate.firstSeenAt : now,
      lastSeenAt: typeof candidate.lastSeenAt === 'string' ? candidate.lastSeenAt : now,
    }
  }

  if (candidate.kind === 'user' && typeof candidate.userId === 'string') {
    return {
      kind: 'user',
      desktop: candidate.desktop === true,
      userId: candidate.userId,
      firstSeenAt: typeof candidate.firstSeenAt === 'string' ? candidate.firstSeenAt : now,
      lastSeenAt: typeof candidate.lastSeenAt === 'string' ? candidate.lastSeenAt : now,
    }
  }

  return null
}

function userActor(userId: string): VersionActorInput {
  const now = new Date().toISOString()
  return {
    kind: 'user',
    userId,
    firstSeenAt: now,
    lastSeenAt: now,
  }
}

export async function shutdown(signal: string) {
  if (shutdownStarted) {
    return
  }

  shutdownStarted = true
  console.log(`[collab-ws] shutting down (${signal})`)

  for (const [docName, doc] of docs.entries()) {
    try {
      await writers.get(doc as RoomDoc)?.flush()
    } catch (error) {
      console.error('[collab-ws] flush on shutdown failed', { docName, error })
    }
  }

  for (const socket of wss.clients) {
    socket.close(1001, 'Server shutting down')
  }

  // A peer that never acknowledges the closing frame must not delay final writes.
  const terminate = setTimeout(() => {
    for (const socket of wss.clients) socket.terminate()
  }, 5000)
  await new Promise<void>(resolve => wss.close(() => server.close(() => resolve())))
  clearTimeout(terminate)
  await Promise.all(closing.values())
  while (rewrites.size) await Promise.all(rewrites.values())
}
