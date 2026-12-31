import { createTreeNote } from './tree-create'
import { attachment, createAttachment, replaceAttachment } from './tree-media'
import { treeHead, readTree, noteStamp, treeScope } from './tree'
import { randomBytes } from 'node:crypto'
import { and, eq, isNull, like, or } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { db } from '@/db'
import { apiTokens } from '@/db/auth-schema'
import { assertUserActive } from '@/server/admin/service'
import { activeSession, ApiError, handleApiError, parseJsonBody } from '@/server/api'
import { writeNoteDocContent } from '@/server/collab/state'
import { invalidateWorkspaceEntries } from '@/server/workspace/events'
import { userVersionActor } from '@/server/workspace/history'
import { listFolderAncestors, requireNoteAccess } from '@/server/workspace/permissions'
import { type Revision, id, markdownFilename, newMarkdown, operation } from '@classy/contracts/drive'
import { digest, DriveError, type Projection } from './room'
import type { Room } from './room'
import type { applyRefRewriteToActiveCollabDoc } from '@/server/collab/invalidation'

type Disk = { room(file: string, projection: Projection): Room }
type Documents = {
  liveText(file: string): Promise<string | undefined>
  checkpoint?(file: string): Promise<void>
  rewrite?: typeof applyRefRewriteToActiveCollabDoc
}
const label = z.object({ name: z.string().trim().min(1).max(80) })
const scope = (file: string) => 'note:' + file

async function account(request: Request) {
  if (request.method !== 'GET' && request.headers.get('origin') !== new URL(process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').origin) {
    throw new ApiError(403, 'Invalid origin')
  }
  const session = await activeSession(request.headers)
  if (!session) throw new ApiError(401, 'Sign in required')
  return session.user.id
}

async function access(file: string, device: string, verified?: Awaited<ReturnType<typeof syncDevice>>) {
  if (device.startsWith('web:')) {
    const userId = device.slice(4)
    await assertUserActive(userId)
    const { note } = await requireNoteAccess(userId, file, 'edit')
    return { note, userId }
  }
  const token = verified ?? await db.query.apiTokens.findFirst({ where: and(
    eq(apiTokens.id, device), isNull(apiTokens.revokedAt),
  ) })
  if (!token || (token.scopes !== scope(file) && !token.scopes.startsWith('tree:'))) throw new ApiError(403, 'Device access denied')
  await assertUserActive(token.userId)
  const { note, role, workspace } = await requireNoteAccess(token.userId, file, 'edit')
  if (workspace.config.localSync === false) throw new ApiError(403, 'File sync is disabled for this workspace.')
  if (token.scopes.startsWith('tree:')) {
    const [, workspaceId, root] = token.scopes.split(':')
    if (!role || workspaceId !== note.workspaceId) throw new ApiError(403, 'Outside sync folder')
    if (root && !(await listFolderAncestors(workspaceId, note.parentFolderId, {})).includes(root)) {
      throw new ApiError(403, 'Outside sync folder')
    }
  }
  return { note, userId: token.userId }
}

function projection(file: string, { liveText, checkpoint, rewrite }: Documents): Projection {
  return {
    async read(actor) {
      // A browser can clear its draft on a match. Node must first save,
      // then read the name and Markdown together, rechecking access after
      // the wait. The Worker already journals live edits before broadcast.
      const save = actor.startsWith('web:') && checkpoint
      if (save) await save(file)
      const { note } = await access(file, actor)
      const text = save ? note.content : await liveText(file) ?? note.content
      return { text, path: markdownFilename(note.name, file), deleted: false, durableText: text === note.content ? undefined : note.content }
    },
    async write(actor, before, next) {
      try {
        const { note, userId } = await access(file, actor)
        const content = await liveText(file) ?? note.content
        if (content === next.text && note.content === next.text) return { path: markdownFilename(note.name, file) }
        if (content !== before.text || note.locked) return 'conflict'
        const desktop = !actor.startsWith('web:')
        const updated = await writeNoteDocContent({
          rewrite, note, baseContent: before.text, content: next.text,
          actor: { kind: 'user', userId, desktop },
          versionActors: [{ ...userVersionActor(userId, new Date().toISOString()), desktop }],
        })
        return { path: markdownFilename(updated.name, file) }
      } catch (error) {
        if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) return 'conflict'
        throw error
      }
    },
  }
}

export function createTreeApi(first: (file: string, deviceId: string, authorization: string) => Promise<Revision>) {
  const app = new Hono()
  app.post('/tree/media', async c => {
    const device = await bearer(c)
    await assertUserActive(device.userId)
    return c.json(await createAttachment(device, c.req.raw))
  })
  app.put('/tree/media/:file', async c => {
    const device = await bearer(c)
    await assertUserActive(device.userId)
    return c.json(await replaceAttachment(device, id.parse(c.req.param('file')), c.req.raw))
  })
  app.use('*', bodyLimit({ maxSize: 800_000 }))
  app.onError((error, c) => {
    if (error instanceof DriveError) return c.json({ error: error.message }, error.status)
    return handleApiError(error, { request: c.req.raw })
  })
  app.get('/devices', async c => {
    const userId = await account(c.req.raw)
    return c.json(await db.query.apiTokens.findMany({
      columns: { id: true, name: true, scopes: true, createdAt: true },
      where: and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), or(like(apiTokens.scopes, 'note:%'), like(apiTokens.scopes, 'tree:%'))),
    }))
  })
  app.post('/files/:file/devices', async c => {
    const userId = await account(c.req.raw)
    const file = id.parse(c.req.param('file'))
    const { workspace } = await requireNoteAccess(userId, file, 'edit')
    if (workspace.config.localSync === false) throw new ApiError(403, 'File sync is disabled for this workspace.')
    const { name } = await parseJsonBody(c.req.raw, label)
    return issue(c, userId, name, scope(file))
  })
  app.post('/trees/:workspace/devices', async c => {
    const user = await account(c.req.raw)
    const { name, folder } = await parseJsonBody(c.req.raw, label.extend({ folder: id.optional() }))
    const scopes = treeScope(id.parse(c.req.param('workspace')), folder)
    await treeHead(user, scopes)
    return issue(c, user, name, scopes)
  })
  app.post('/tree/notes', async c => {
    const device = await bearer(c)
    await assertUserActive(device.userId)
    const input = await parseJsonBody(c.req.raw, newMarkdown)
    const firstRevision = c.req.query('recover') === '1'
      ? (file: string) => first(file, device.id, c.req.header('Authorization')!)
      : undefined
    return c.json(await createTreeNote(device, input, firstRevision), 201)
  })
  app.get('/tree/media/:file', async c => {
    const device = await bearer(c)
    await assertUserActive(device.userId)
    return attachment(device, id.parse(c.req.param('file')), c.req.raw)
  })
  app.get('/tree', async c => {
    const device = await bearer(c)
    await assertUserActive(device.userId)
    if (c.req.query('check') === 'access') {
      await treeHead(device.userId, device.scopes)
      return c.body(null, 204)
    }
    const result = await readTree(device.userId, device.scopes, c.req.query('since'))
    c.header('Cache-Control', 'private, no-store')
    return result ? c.json(result) : c.body(null, 204)
  })

  async function issue(c: Context, userId: string, name: string, scopes: string) {
    const token = 'clsy_sync_' + randomBytes(32).toString('base64url')
    const now = new Date().toISOString()
    const device = crypto.randomUUID()
    await db.insert(apiTokens).values({
      id: device, userId, name, prefix: token.slice(0, 16), tokenHash: await digest(token),
      scopes, createdAt: now, updatedAt: now,
    })
    return c.json({ id: device, token }, 201)
  }
  app.delete('/devices/:device', async c => {
    const userId = await account(c.req.raw)
    const now = new Date().toISOString()
    const [revoked] = await db.update(apiTokens).set({ revokedAt: now, updatedAt: now }).where(and(
      eq(apiTokens.id, id.parse(c.req.param('device'))), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt),
      or(like(apiTokens.scopes, 'note:%'), like(apiTokens.scopes, 'tree:%')),
    )).returning({ scopes: apiTokens.scopes })
    if (revoked?.scopes.startsWith('tree:')) {
      invalidateWorkspaceEntries(revoked.scopes.split(':')[1])
    }
    return c.body(null, 204)
  })

  function bearer(c: Context) {
    return syncDevice(c.req.header('Authorization'))
  }

  return app
}

export function createSyncApi(disk: Disk, documents: Documents) {
  const room = (file: string) => disk.room(file, projection(file, documents))
  const app = createTreeApi((file, actor) => room(file).history(actor, 1))

  async function open(c: Context) {
    const file = id.parse(c.req.param('file'))
    if (!c.req.raw.headers.has('Authorization')) {
      // account already checked suspension. The projection still rechecks
      // both suspension and permissions after waiting for the room queue.
      const userId = await account(c.req.raw)
      await requireNoteAccess(userId, file, 'edit')
      const actor = 'web:' + userId
      return { actor, room: room(file) }
    }
    const device = await syncDevice(c.req.header('Authorization'))
    await access(file, device.id, device)
    return { actor: device.id, room: room(file) }
  }

  app.get('/files/:file/head', async c => {
    const { actor, room } = await open(c)
    if (c.req.query('stamp') === '1') {
      const head = await room.hydration(actor)
      const updated = await noteStamp(c.req.param('file'), head.text)
      return c.json({ rev: head.rev, text: head.text, path: head.path, deleted: head.deleted, updated })
    }
    const head = await room.snapshot(actor)
    return c.json({ ...head, conflicts: head.conflicts.filter(conflict => conflict.actor === actor) })
  })
  app.get('/files/:file/history/:rev', async c => {
    const { actor, room } = await open(c)
    const revision = await room.history(actor, Number(c.req.param('rev')))
    if (c.req.query('stamp') === '1') {
      const updated = await noteStamp(c.req.param('file'), revision.text)
      return c.json({ ...revision, updated })
    }
    return c.json(revision)
  })
  app.post('/files/:file/operations', async c => {
    const { actor, room } = await open(c)
    const op = await parseJsonBody(c.req.raw, operation)
    if (op.action !== 'edit' && op.action !== 'resolve') throw new ApiError(403, 'Use Classy to manage this note')
    return c.json(await room.commit(actor, op))
  })
  return app
}

export async function syncDevice(authorization: string | undefined) {
  const token = authorization?.match(/^Bearer (clsy_sync_[\w-]+)$/)?.[1]
  if (!token) throw new ApiError(401, 'Device token required')
  const device = await db.query.apiTokens.findFirst({ where: and(
    eq(apiTokens.tokenHash, await digest(token)), isNull(apiTokens.revokedAt),
  ) })
  // Native providers stop on a revoked credential. A workspace policy can
  // temporarily forbid the same device and returns 403 after authentication.
  if (!device) throw new ApiError(401, 'Invalid device token')
  return device
}
