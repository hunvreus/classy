import { Hono } from 'hono'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import * as Y from 'yjs'
import { currentPresence, nextPresenceUpdate } from '@/server/agents/selection'
import { ApiError } from '@/server/api-error'
import { canRewrite, roomEditors } from '@/server/collab/access'
import { agentAwareness } from '@/server/collab/agent-awareness'
import type { CollabAgentPresencePayload, Rewrite } from '@/server/collab/invalidation'
import { prepareRewrite } from '@/server/collab/rewrite'
import { readRoomState } from '@/server/collab/snapshot'
import { getRoomName } from '@/server/collab/room'
import { verifyCollabToken } from '@/server/collab/token'
import { Room } from '@/server/drive/room'
import { rewriteStoredSource } from '@/server/refs/rewrite'
import { createSyncApi } from '@/server/drive/sync'
import { userVersionActor, agentVersionActor, type VersionActorInput } from '@/server/workspace/history'
import { SocketAccess } from './access'
import { bindings } from './bindings'
import { replyToClose } from './connections'
import { DocumentLog } from './document-log'

const saveDelay = 1_500
const maxSaveDelay = 5_000

type AccessBatch = { size: number; editors?: ReadonlyMap<string, string> }
type Socket = WebSocket
type Peer = { userId: string, noteId: string, client?: number, clock?: number }
function peer(ws: Socket): Peer { return ws.deserializeAttachment() }
function packet(type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, type)
  write(encoder)
  return encoding.toUint8Array(encoder)
}
function presence(client: number, clock: number, json: string) {
  const update = packet(1, encoder => {
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, clock)
    encoding.writeVarString(encoder, json)
  })
  return packet(1, encoder => encoding.writeVarUint8Array(encoder, update))
}

// Both the Drive projection and internal API need the committed directory
// row. A logged update can still be awaiting its checkpoint.
export function confirmRewrite(result: 'conflict' | 'applied' | 'pending') {
  if (result === 'pending') {
    throw new ApiError(503, 'The edit is pending. Check the note before retrying.', { 'Retry-After': '2' }, 'checkpoint_pending')
  }
  return result
}

export class Document {
  private readonly access = new SocketAccess()
  private readonly log: DocumentLog
  private drive?: Room
  private save?: { due: number; deadline: number }
  private lastEdit?: number
  private disconnected = false
  private queued?: AccessBatch
  private queue = Promise.resolve()
  private rewrites = Promise.resolve()
  private readonly sql
  private readonly api

  constructor(private readonly ctx: DurableObjectState) {
    this.sql = ctx.storage.sql
    this.log = new DocumentLog(ctx.storage)
    this.sql.exec('create table if not exists agents (client integer primary key autoincrement, name text unique, clock integer, data text)')
    this.api = new Hono().route('/api/sync', createSyncApi({
      room: (_file, projection) => this.drive ??= new Room({
        sql: (query, ...args) => this.sql.exec(query, ...args).toArray(),
        transaction: fn => ctx.storage.transactionSync(fn),
        async put(hash, text) { await bindings.BYTES.put(hash, text) },
      }, projection),
    }, {
      liveText: async file => (await this.log.load(file)).getText('content').toString(),
      rewrite: async input => ({ status: confirmRewrite(await this.rewrite(input)) }),
    }))
  }

  private serialize<T>(fn: () => Promise<T>, batch?: AccessBatch) {
    // Only messages already waiting together may share a permission read.
    // Seal the group before the read starts or any other room operation joins.
    this.queued = batch && ++batch.size < 16 ? batch : undefined
    const result = this.queue.then(() => {
      if (this.queued === batch) this.queued = undefined
      return fn()
    })
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private connected(except?: Socket) {
    return this.ctx.getWebSockets().some(ws => ws !== except && ws.readyState === 1)
  }

  fetch(request: Request) {
    return this.serialize(async () => {
      try {
        return await this.handle(request)
      } finally {
        if (!this.connected()) this.log.release()
      }
    })
  }

  private async handle(request: Request) {
    const url = new URL(request.url)
    const file = url.pathname.split('/').at(-1)!
    if (url.pathname.startsWith('/api/sync/')) return this.api.fetch(request)
    if (url.pathname.startsWith('/internal/')) {
      if (url.pathname.startsWith('/internal/agents/')) return Response.json(this.agents().map(row => row.data))
      if (url.pathname.startsWith('/internal/presence/')) {
        const payload = await request.json() as CollabAgentPresencePayload
        const key = JSON.stringify([payload.agentId, payload.instanceId])
        this.sql.exec('insert into agents(name,clock,data) values(?,1,?) on conflict(name) do update set clock=clock+1,data=excluded.data',
          key, JSON.stringify(payload))
        if (this.connected() && (await this.checkEditors(file)).size) {
          const doc = await this.log.load(file)
          const row = this.agents().find(row => row.key === key)
          if (row) this.broadcast(this.agentPacket(doc, row))
        }
        await this.schedule(nextPresenceUpdate(payload))
        return Response.json({ status: 'applied' })
      }
      if (url.pathname.startsWith('/internal/checkpoint/')) {
        const options = await request.json<{ closeEditors?: boolean } | null>()
        const accepted = await this.checkpoint()
        if (accepted && options?.closeEditors) this.closeEditors()
        return new Response(null, { status: accepted ? 204 : 409 })
      }
      if (url.pathname.startsWith('/internal/invalidate/')) {
        const ids = await request.json() as string[] | null
        this.closeEditors(ids ? new Set(ids) : undefined)
        return new Response(null, { status: 204 })
      }
      if (url.pathname.startsWith('/internal/rewrite/')) return Response.json(await this.rewrite(await request.json() as Rewrite))
      if (!this.connected() && !this.log.pending()) return Response.json({ status: 'inactive' })
      const options = request.body && await request.json<{ includeState?: boolean } | null>()
      return Response.json(await readRoomState(await this.log.load(file), options?.includeState))
    }

    const token = verifyCollabToken(url.searchParams.get('token') ?? '')
    if (!token || token.noteId !== file || token.room !== getRoomName(file) ||
      token.access !== 'write') return new Response(null, { status: 403 })
    // Register before checking access. A concurrent revocation then either
    // fails the check or queues an invalidation behind this handshake.
    const first = !this.connected()
    const pair = new WebSocketPair()
    const socket = pair[1]
    let doc: Y.Doc
    try {
      if (first) {
        this.disconnected = false
        await bindings.DIRECTORY.prepare(
          'INSERT OR REPLACE INTO connected_documents (note_id, workspace_id) SELECT id, workspace_id FROM notes WHERE id = ?'
        ).bind(file).run()
      }
      if (!await this.access.allow(socket, false, async () => (await roomEditors(file, [token.userId])).has(token.userId))) {
        return new Response(null, { status: 403 })
      }
      doc = await this.log.load(file)
      this.ctx.acceptWebSocket(socket)
      socket.serializeAttachment({ userId: token.userId, noteId: file })
    } catch {
      return new Response(null, { status: 503 })
    } finally {
      if (first && !this.connected()) await this.disconnect(file)
    }
    socket.send(packet(0, encoder => sync.writeSyncStep1(encoder, doc)))
    for (const row of this.agents()) socket.send(this.agentPacket(doc, row))
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  private async checkEditors(noteId: string, sender?: string) {
    const users = new Set(this.ctx.getWebSockets().filter(ws => ws.readyState === 1).map(ws => peer(ws).userId))
    if (sender) users.add(sender)
    if (!users.size) return new Map<string, string>()
    // Split live traffic across two independent queues per directory.
    const shard = noteId.charCodeAt(noteId.length - 1) % 2
    const allowed = await bindings.EDITOR_ACCESS.getByName(String(shard)).check(noteId, [...users])
    for (const id of allowed.keys()) users.delete(id)
    if (users.size) this.closeEditors(users)
    return allowed
  }

  webSocketMessage(socket: Socket, message: ArrayBuffer | string) {
    const batch: AccessBatch = this.queued ?? { size: 0 }
    return this.serialize(async () => {
      if (typeof message === 'string' || message.byteLength > 1_000_000) return socket.close(1009)
      if (socket.readyState !== 1) return
      const decoder = decoding.createDecoder(new Uint8Array(message))
      const type = decoding.readVarUint(decoder)
      const info = peer(socket)
      const { userId, noteId } = info
      const cursor = type === 1 ? this.readAwareness(socket, info, decoding.readVarUint8Array(decoder)) : undefined
      if (type !== 0 && !cursor) return
      try {
        const allowed = await this.access.allow(socket, type === 1, async () => {
          batch.editors ??= await this.checkEditors(noteId, userId)
          return batch.editors.has(userId)
        })
        if (!allowed) return
      } catch {
        return socket.close(1011, 'Access check unavailable')
      }
      if (cursor) {
        socket.serializeAttachment({ ...info, client: cursor.client, clock: cursor.clock })
        // y-websocket uses the echo of its own heartbeat to distinguish
        // an idle room from a broken connection.
        return this.broadcast(presence(cursor.client, cursor.clock, cursor.json))
      }
      const doc = await this.log.load(noteId)
      const kind = decoding.readVarUint(decoder)
      const data = decoding.readVarUint8Array(decoder)
      if (kind === sync.messageYjsSyncStep1) {
        socket.send(packet(0, encoder => sync.writeSyncStep2(encoder, doc, data)))
      } else if (kind === sync.messageYjsSyncStep2 || kind === sync.messageYjsUpdate) {
        await this.append(noteId, userVersionActor(userId, new Date().toISOString()), doc, () => Y.applyUpdate(doc, data))
      }
    }, batch).catch(() => socket.close(1011, 'Could not persist update'))
  }

  // y-websocket forwards other clients' cursor changes back to us. Only the
  // socket that owns a cursor can publish it, so discard echoes before D1.
  private readAwareness(socket: Socket, info: Peer, data: Uint8Array) {
    const decoder = decoding.createDecoder(data)
    if (decoding.readVarUint(decoder) !== 1) return
    const client = decoding.readVarUint(decoder)
    if (client > 0xffffffff || (info.client !== undefined && info.client !== client)) return
    if (info.client === undefined && this.ctx.getWebSockets().some(other => other !== socket && peer(other).client === client)) return
    const clock = decoding.readVarUint(decoder)
    const value = JSON.parse(decoding.readVarString(decoder))
    if (value?.user) value.user = { ...value.user, id: info.userId, kind: 'user' }
    return { client, clock, json: JSON.stringify(value) }
  }

  private async disconnect(file: string) {
    // Several close events can all observe zero open sockets. Only the
    // first one needs to flush and remove this room from the directory.
    if (this.disconnected) return
    // A failed final flush or index deletion must survive hibernation.
    await this.ctx.storage.put('disconnect', file)
    await this.flush(file)
  }

  private async flush(disconnected?: string) {
    try {
      await this.checkpoint()
      if (!disconnected && this.connected()) return
      this.log.release()
      const file = disconnected ?? await this.ctx.storage.get<string>('disconnect')
      if (file) {
        await bindings.DIRECTORY.prepare('DELETE FROM connected_documents WHERE note_id = ?').bind(file).run()
        await this.ctx.storage.delete('disconnect')
        this.disconnected = true
      }
    } catch (error) {
      // The platform only retries a failed alarm a bounded number of times.
      await this.schedule(Date.now() + 15_000)
      console.warn('Retrying document checkpoint or disconnect', error)
    }
  }

  webSocketClose(socket: Socket, code: number, reason: string) {
    replyToClose(socket, code, reason)
    return this.removePeer(socket)
  }

  webSocketError(socket: Socket) { return this.removePeer(socket) }

  private removePeer(socket: Socket) {
    return this.serialize(async () => {
      this.access.invalidate(socket)
      const { client, clock, noteId } = peer(socket)
      if (client !== undefined) this.broadcast(presence(client, (clock ?? 0) + 1, 'null'), socket)
      if (!this.connected(socket)) await this.disconnect(noteId)
    })
  }

  private broadcast(data: Uint8Array, sender?: Socket) {
    for (const ws of this.ctx.getWebSockets()) if (ws !== sender && ws.readyState === 1) ws.send(data)
  }

  private async append(file: string, actor: VersionActorInput, doc: Y.Doc, apply: () => void) {
    const bytes = await this.log.append(file, actor, doc, apply, () => this.scheduleSave())
    if (!bytes) return
    this.broadcast(packet(0, encoder => sync.writeUpdate(encoder, bytes)))
  }

  private async rewrite(input: Rewrite) {
    // Keep the inactive check and the guarded write inside the same room
    // operation. A connection must never hydrate between those two steps.
    if (input.source && !this.connected() && !this.log.pending()) {
      this.log.release()
      return rewriteStoredSource(input)
    }
    const doc = await this.log.load(input.noteId)
    const text = doc.getText('content')
    const replacements = prepareRewrite(text.toString(), input)
    if (!replacements) return 'conflict' as const
    const editors = await this.checkEditors(input.noteId, input.actor.kind === 'user' ? input.actor.userId : undefined)
    if (!await canRewrite(input.noteId, input.actor, editors, input.lease)) return 'conflict' as const
    const now = new Date().toISOString()
    const actor = input.actor.kind === 'user'
      ? { ...userVersionActor(input.actor.userId, now), desktop: input.actor.desktop }
      : agentVersionActor(input.actor.agentId, now)
    await this.append(input.noteId, actor, doc, () => doc.transact(() => {
      for (const r of replacements) {
        text.delete(r.from, r.to - r.from)
        text.insert(r.from, r.newText)
      }
    }))
    // Retry the checkpoint, never the edit. The scheduled alarm owns
    // recovery after a longer outage. Rejection is a definitive result.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.checkpoint() ? 'applied' as const : 'conflict' as const
      } catch (error) {
        if (attempt === 0) continue
        console.error('Document checkpoint pending', error)
        return 'pending' as const
      }
    }
  }

  private agents() {
    return this.sql.exec('select * from agents').toArray().flatMap(row => {
      const data = JSON.parse(String(row.data)) as CollabAgentPresencePayload
      const client = Number(row.client) + 0x100000000
      const clock = Number(row.clock)
      if (Date.parse(data.expiresAt) > Date.now()) return [{ key: row.name, client, clock, data }]
      this.sql.exec('delete from agents where client=?', row.client)
      this.broadcast(presence(client, clock + 1, 'null'))
      return []
    })
  }

  private agentPacket(doc: Y.Doc, row: { client: number, clock: number, data: CollabAgentPresencePayload }) {
    const state = agentAwareness(doc, row.data, Y.createRelativePositionFromTypeIndex)
    return presence(row.client, row.clock, JSON.stringify(state))
  }

  // The log is already durable before broadcast. Keep the first alarm
  // armed and defer only the directory projection while typing continues.
  // After hibernation the alarm can always checkpoint immediately.
  private async scheduleSave() {
    const now = Date.now()
    const due = now + saveDelay
    const continuous = this.lastEdit !== undefined && now - this.lastEdit < saveDelay
    this.lastEdit = now
    if (this.save) {
      this.save.due = Math.min(due, this.save.deadline)
      return
    }
    // Spread the first checkpoint of simultaneous typing bursts across D1.
    // Subsequent windows can use the full interval without lining up again.
    const spread = continuous ? 0 : Math.floor(Math.random() * (maxSaveDelay - saveDelay))
    await this.schedule(due)
    this.save = { due, deadline: now + maxSaveDelay - spread }
  }

  private async schedule(time: number) {
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > time) await this.ctx.storage.setAlarm(time)
  }

  alarm() {
    return this.serialize(async () => {
      if (this.save && this.save.due > Date.now() && this.connected()) await this.schedule(this.save.due)
      else await this.flush()
      for (const row of this.agents()) {
        const data = currentPresence(row.data)
        if (data !== row.data) {
          this.sql.exec('update agents set clock=clock+1,data=? where name=?', JSON.stringify(data), row.key)
          if (this.connected() && (await this.checkEditors(data.noteId)).size) {
            const doc = await this.log.load(data.noteId)
            this.broadcast(this.agentPacket(doc, { ...row, clock: row.clock + 1, data }))
          }
        }
        await this.schedule(nextPresenceUpdate(data))
      }
    })
  }

  private closeEditors(ids?: ReadonlySet<string>) {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== 1 || (ids && !ids.has(peer(socket).userId))) continue
      this.access.invalidate(socket)
      socket.close(4001, 'Access changed')
    }
  }

  private async checkpoint() {
    this.save = undefined
    const accepted = await this.log.checkpoint(rewrite => {
      this.rewrites = this.rewrites.then(rewrite).catch(error => console.error('Could not rewrite references', error))
      this.ctx.waitUntil(this.rewrites)
    })
    if (!accepted) this.closeEditors()
    return accepted
  }
}
