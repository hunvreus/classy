import { noteShortestAliases } from '@classy/contracts/workspace-links'
import { connectionDisplayName } from './display-name'
import { currentPresence } from './selection'
import { byteLength } from '@/db/operations'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { editSnapshot, assertBaseToken, mutationBase, snapshotForNote, type AgentEditSelection } from './edits'
import type { AgentOperation, AgentEditOperation } from './requests'
import { readAgentDocument, resolveCommentAnchor } from './document'
import { agentVersionActor } from '@/server/workspace/history'

import { db } from '@/db'
import { agents, files, folders, notes } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { agentActorRef } from '@/server/actors'
import {
  agentGrant,
  bestAgentRole,
  hasAgentRole,
  requireAgentEntryParentAccess,
  requireAgentNoteAccess,
  type AgentContext,
  type AgentRole,
} from '@/server/agents/service'
import {
  ackAgentNoteEvents,
  listAgentNoteEvents,
  listAgentPresence,
  upsertAgentPresence,
  type AgentPresence,
  type AgentPresenceStatus,
} from '@/server/agents/events'
import {
  type CollabAgentPresencePayload,
  listActiveCollabAgentPresence,
  upsertActiveCollabAgentPresence,
} from '@/server/collab/invalidation'
import { writeNoteDocContent } from '@/server/collab/state'
import {
  createCommentReplyForAgent,
  createCommentThreadForAgent,
  listCommentThreadsForAgent,
  resolveCommentThreadForAgent,
} from '@/server/comments/service'
import { recordEvent } from '@/server/events/service'
import { reindexNoteRefs, reconcileTargetRefs } from '@/server/refs/service'
import { createFolderForWorkspace, createNoteForWorkspace, defaultNote } from '@/server/workspace/entry'
import { publishWorkspaceEvent } from '@/server/workspace/events'

type NoteRow = typeof notes.$inferSelect
type FolderRow = typeof folders.$inferSelect
type AgentResourceType = 'note' | 'folder' | 'file'
type AgentMarkKind = 'comment' | 'provenance'

export function agentInstanceId(request: Request) {
  return request.headers.get('x-agent-instance-id')?.trim() || null
}

function capabilitiesForRole(role: AgentRole) {
  const capabilities = ['state', 'snapshot', 'events', 'presence']
  if (hasAgentRole(role, 'comment')) capabilities.push('comment')
  if (hasAgentRole(role, 'edit')) capabilities.push('edit', 'files')
  return capabilities
}

export async function getAgentMe(context: AgentContext) {
  const role = bestAgentRole(context.grants.map((grant) => grant.role)) ?? 'view'
  return {
    agent: {
      id: context.agent.id,
      name: context.agent.name,
      ownerUserId: context.agent.ownerUserId,
      workspaceId: context.agent.workspaceId,
    },
    token: {
      prefix: context.token.tokenPrefix,
      expiresAt: context.token.expiresAt,
      lastUsedAt: context.token.lastUsedAt,
    },
    grants: context.grants,
    capabilities: capabilitiesForRole(role),
  }
}

export async function listAgentResources(context: AgentContext, input: {
  cursor?: string | null
  limit?: number | null
  parentId?: string | null
  type?: AgentResourceType | null
}) {
  const limit = clampLimit(input.limit)
  const resources = (await collectAgentResources(context))
    .filter((resource) => !input.type || resource.type === input.type)
    .filter((resource) => input.parentId === undefined || input.parentId === null || resource.parentFolderId === input.parentId)
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))

  const offset = parseCursor(input.cursor)
  const page = resources.slice(offset, offset + limit)
  const nextOffset = offset + page.length

  return {
    resources: page,
    nextCursor: nextOffset < resources.length ? String(nextOffset) : null,
  }
}

export async function searchAgentResources(context: AgentContext, input: {
  limit?: number | null
  q: string | null
  type?: AgentResourceType | null
}) {
  const query = input.q?.trim().toLocaleLowerCase() ?? ''
  if (!query) {
    return { results: [] }
  }

  const resources = (await collectAgentResources(context, query))
    .filter((resource) => !input.type || resource.type === input.type)
    .slice(0, clampLimit(input.limit))

  return { results: resources }
}

export async function getAgentNoteState(context: AgentContext, noteId: string, kinds: Array<AgentMarkKind>) {
  const { note, grant, visibleParentId } = await requireAgentNoteAccess(context, noteId, 'view')
  const { content } = await readAgentDocument(note.id)
  const role = grant.role
  const marks = kinds.length === 0 || kinds.includes('comment')
    ? await commentMarks(context.agent.id, note.id)
    : []

  return {
    note: formatNote(note, visibleParentId),
    markdown: content,
    mutationBase: mutationBase(note, content),
    permissions: permissionsForRole(role),
    marks,
    presence: mergeAgentPresence(
      listAgentPresence(note.id),
      await listActiveCollabAgentPresence(note.id),
    ),
    _links: {
      snapshot: `/api/agent/notes/${note.id}/snapshot`,
      edits: `/api/agent/notes/${note.id}/edits`,
      ops: `/api/agent/notes/${note.id}/ops`,
      presence: `/api/agent/notes/${note.id}/presence`,
      events: `/api/agent/notes/${note.id}/events/stream`,
    },
  }
}

export async function getAgentNoteSnapshot(context: AgentContext, noteId: string, version?: string | null) {
  const { note } = await requireAgentNoteAccess(context, noteId, 'view')
  if (version != null && version !== note.updatedAt) throw new ApiError(409, 'Note changed. Refresh the listing.')
  return snapshotForNote(note, (await readAgentDocument(note.id)).content)
}

export async function getAgentNote(context: AgentContext, noteId: string) {
  const { note, visibleParentId } = await requireAgentNoteAccess(context, noteId, 'view')
  return {
    note: {
      ...formatNote(note, visibleParentId),
      content: (await readAgentDocument(note.id)).content,
    },
    agent: {
      id: context.agent.id,
      name: context.agent.name,
    },
  }
}

export async function createAgentNote(context: AgentContext, input: {
  content?: string
  parentFolderId: string | null
}) {
  const content = input.content ?? defaultNote.content
  const actor = agentActorRef(context.agent.id)
  const note = await createNoteForWorkspace(
    context.agent.workspaceId,
    input.parentFolderId,
    content,
    actor,
    'create',
    { reserve: tx => requireAgentEntryParentAccess(context, tx, input.parentFolderId) },
  )

  await reindexNoteRefs(note)
  await reconcileTargetRefs({
    actor,
    aliases: noteShortestAliases(note.name),
    workspaceId: note.workspaceId,
  })
  await recordEvent({
    actor,
    type: 'note.created',
    workspaceId: note.workspaceId,
    resource: { type: 'note', id: note.id },
    parentResource: note.parentFolderId ? { type: 'folder', id: note.parentFolderId } : null,
    data: { name: note.name, parentFolderId: note.parentFolderId },
  })
  publishWorkspaceEvent({
    type: 'entries.invalidate',
    workspaceId: note.workspaceId,
  })

  const snapshot = snapshotForNote(note, content)
  return {
    ...snapshot,
    note: {
      ...snapshot.note,
      parentFolderId: note.parentFolderId,
    },
  }
}

export async function createAgentFolder(context: AgentContext, input: {
  parentFolderId: string | null
}) {
  const folder = await createFolderForWorkspace(context.agent.workspaceId, input.parentFolderId,
    tx => requireAgentEntryParentAccess(context, tx, input.parentFolderId))
  publishWorkspaceEvent({
    type: 'entries.invalidate',
    workspaceId: folder.workspaceId,
  })
  return folder
}

export async function applyAgentEdits(context: AgentContext, noteId: string, input: {
  baseToken: string
  dryRun?: boolean
  operations: Array<AgentEditOperation>
  returnMinimal?: boolean
}) {
  const { note } = await requireAgentNoteAccess(context, noteId, 'edit')
  const { content: baseContent } = await readAgentDocument(note.id)
  const snapshot = snapshotForNote(note, baseContent)
  assertBaseToken(snapshot.mutationBase.token, input.baseToken)

  const { content, selection } = editSnapshot(snapshot, input.operations)
  if (input.dryRun) {
    return {
      ok: true,
      dryRun: true,
      revision: snapshot.mutationBase.revision,
      appliedCount: input.operations.length,
      mutationBase: snapshot.mutationBase,
      selection,
    }
  }

  const nextNote = await writeAgentNoteContent(context, note, baseContent, content)
  const nextSnapshot = snapshotForNote(nextNote)
  return {
    ok: true,
    revision: nextSnapshot.mutationBase.revision,
    appliedCount: input.operations.length,
    mutationBase: nextSnapshot.mutationBase,
    selection,
    ...(input.returnMinimal ? {} : { snapshot: nextSnapshot }),
  }
}

export async function applyAgentOps(context: AgentContext, noteId: string, input: {
  baseToken: string
  operations: Array<AgentOperation>
}) {
  if (input.operations.length !== 1) {
    throw new ApiError(400, 'Only one operation is allowed per request', undefined, 'bad_request')
  }
  const [operation] = input.operations
  const actor = context.agent.id
  const role = operation.type === 'rewrite.apply' ? 'edit' : 'comment'
  const { note } = await requireAgentNoteAccess(context, noteId, role)
  const document = await readAgentDocument(note.id)
  assertBaseToken(mutationBase(note, document.content).token, input.baseToken)

  if (operation.type === 'rewrite.apply') {
    const updated = await writeAgentNoteContent(context, note, document.content, operation.content)
    const base = mutationBase(updated)
    return { ok: true, results: [{ type: operation.type, mutationBase: base }], selection: null, mutationBase: base }
  }

  let selection: AgentEditSelection | null = null
  let result
  if (operation.type === 'comment.add') {
    const { range, ...anchor } = await resolveCommentAnchor(note, document, operation.anchor)
    const thread = await createCommentThreadForAgent(actor, note.id, { ...anchor, body: operation.text })
    selection = { anchor: range.from, head: range.to }
    result = { type: operation.type, thread }
  } else if (operation.type === 'comment.reply') {
    const thread = await createCommentReplyForAgent(actor, note.id, operation.markId, operation.text, {
      resolve: operation.resolve === true,
    })
    result = { type: operation.type, thread }
  } else {
    await resolveCommentThreadForAgent(actor, note.id, operation.markId, operation.type === 'comment.resolve')
    result = { type: operation.type, markId: operation.markId }
  }

  publishWorkspaceEvent({ type: 'comments.invalidate', workspaceId: note.workspaceId, noteId: note.id }, actor)
  const updated = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
  return { ok: true, results: [result], selection, mutationBase: mutationBase(updated ?? note, document.content) }
}

export async function updateAgentPresence(context: AgentContext, noteId: string, input: {
  instanceId: string | null
  selection: Record<string, unknown> | null
  status: AgentPresenceStatus
  summary: string | null
}) {
  const { note } = await requireAgentNoteAccess(context, noteId, 'view')
  const [identity]=await db.select({name:connectionDisplayName}).from(agents).where(eq(agents.id,context.agent.id))
  const presence = upsertAgentPresence({
    agentId: context.agent.id,
    instanceId: input.instanceId,
    name: identity?.name ?? 'Agent',
    noteId: note.id,
    workspaceId: note.workspaceId,
    status: input.status,
    summary: input.summary,
    selection: input.selection,
  })
  await upsertActiveCollabAgentPresence({
    agentId: presence.agentId,
    expiresAt: presence.expiresAt,
    instanceId: presence.instanceId,
    name: presence.name,
    noteId: presence.noteId,
    selection: presence.selection,
    status: presence.status,
    summary: presence.summary,
    updatedAt: presence.updatedAt,
    workspaceId: presence.workspaceId,
  })

  return {
    ok: true,
    expiresAt: presence.expiresAt,
  }
}

export async function listAgentPendingEvents(context: AgentContext, noteId: string, after: string | null) {
  await requireAgentNoteAccess(context, noteId, 'view')
  return listAgentNoteEvents(noteId, after)
}

export async function ackAgentEvents(context: AgentContext, noteId: string, input: {
  instanceId: string | null
  upToId: string
}) {
  await requireAgentNoteAccess(context, noteId, 'view')
  await ackAgentNoteEvents({
    agentId: context.agent.id,
    instanceId: input.instanceId,
    noteId,
    upToId: input.upToId,
  })
  return { ok: true as const }
}

function mergeAgentPresence(
  localPresence: Array<AgentPresence>,
  collabPresence: Array<CollabAgentPresencePayload>,
) {
  const byKey = new Map<string, AgentPresence | CollabAgentPresencePayload>()
  for (const presence of localPresence) {
    byKey.set(agentPresenceKey(presence.noteId, presence.agentId, presence.instanceId), presence)
  }
  for (const presence of collabPresence) {
    byKey.set(agentPresenceKey(presence.noteId, presence.agentId, presence.instanceId), presence)
  }
  return Array.from(byKey.values()).map(currentPresence)
}

function agentPresenceKey(noteId: string, agentId: string, instanceId: string | null) {
  return `${noteId}:${agentId}:${instanceId ?? ''}`
}

async function collectAgentResources(context: AgentContext, query = '') {
  const matches = (value: string) => !query || value.toLocaleLowerCase().includes(query)
  const position = query ? sql<number>`instr(lower(${notes.content}), ${query})` : sql<number>`0`
  const start = query ? sql`max(1, ${position} - 48)` : sql`1`
  const workspaceId = context.agent.workspaceId
  const [folderRows, noteRows, fileRows] = await Promise.all([
    db.query.folders.findMany({
      where: and(eq(folders.workspaceId, workspaceId), isNull(folders.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    db.query.notes.findMany({
      columns: { id: true, workspaceId: true, parentFolderId: true, name: true, updatedAt: true },
      extras: {
        size: byteLength(notes.content).as('content_size'),
        position: position.as('match_position'),
        snippet: sql<string>`substr(${notes.content}, ${start}, 180)`.as('snippet'),
      },
      where: and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    db.query.files.findMany({
      where: and(eq(files.workspaceId, workspaceId), isNull(files.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
  ])
  const ancestors = folderAncestorMap(workspaceId, folderRows)
  const roleFor = (folderId: string | null, noteId?: string) =>
    agentGrant(context.grants, workspaceId, folderId ? ancestors.get(folderId) ?? [] : [], noteId)?.role
  const visibleParent = (id: string | null) => id && roleFor(id) ? id : null

  return [
    ...folderRows.flatMap((folder) => {
      const role = roleFor(folder.id)
      return role && matches(folder.name)
        ? [{
            type: 'folder' as const,
            id: folder.id,
            workspaceId: folder.workspaceId,
            parentFolderId: visibleParent(folder.parentFolderId),
            name: folder.name,
            updatedAt: folder.updatedAt,
            role,
          }]
        : []
    }),
    ...noteRows.flatMap((note) => {
      const role = roleFor(note.parentFolderId, note.id)
      return role && (matches(note.name) || note.position > 0 || matches(note.snippet))
        ? [{
            type: 'note' as const,
            id: note.id,
            workspaceId: note.workspaceId,
            parentFolderId: visibleParent(note.parentFolderId),
            name: note.name,
            updatedAt: note.updatedAt,
            role,
            size: note.size,
            snippet: note.snippet,
          }]
        : []
    }),
    ...fileRows.flatMap((file) => {
      const role = roleFor(file.parentFolderId)
      return role && matches(file.name)
        ? [{
            type: 'file' as const,
            id: file.id,
            workspaceId: file.workspaceId,
            parentFolderId: visibleParent(file.parentFolderId),
            name: file.name,
            updatedAt: file.updatedAt,
            role,
            mimeType: file.mimeType,
            size: file.size,
          }]
        : []
    }),
  ]
}

function folderAncestorMap(workspaceId: string, folderRows: Array<FolderRow>) {
  const byId = new Map(folderRows.map((folder) => [folder.id, folder]))
  const result = new Map<string, Array<string>>()
  for (const folder of folderRows) {
    const ancestors: Array<string> = [folder.id]
    let cursor = folder.parentFolderId
    while (cursor) {
      if (ancestors.includes(cursor)) throw new ApiError(409, 'Folder cycle')
      const parent = byId.get(cursor)
      if (!parent || parent.workspaceId !== workspaceId) break
      ancestors.push(parent.id)
      cursor = parent.parentFolderId
    }
    result.set(folder.id, ancestors)
  }
  return result
}

function formatNote(note: NoteRow, parentFolderId: string | null) {
  return {
    id: note.id,
    workspaceId: note.workspaceId,
    parentFolderId,
    name: note.name,
    locked: note.locked,
    updatedAt: note.updatedAt,
  }
}

function permissionsForRole(role: AgentRole) {
  return {
    role,
    canComment: hasAgentRole(role, 'comment'),
    canEdit: hasAgentRole(role, 'edit'),
  }
}

async function commentMarks(agentId: string, noteId: string) {
  const threads = await listCommentThreadsForAgent(agentId, noteId)
  return threads.map((thread) => ({
    id: thread.id,
    kind: 'comment' as const,
    quote: thread.createdText,
    resolved: Boolean(thread.resolvedAt),
    anchorStart: thread.anchorStart,
    anchorEnd: thread.anchorEnd,
    thread: thread.messages.map((message, index) => ({
      id: message.id,
      actor: message.user,
      text: message.body,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
      root: index === 0,
    })),
  }))
}

async function writeAgentNoteContent(context: AgentContext, note: NoteRow, baseContent: string, content: string) {
  return writeNoteDocContent({
    actor: {
      kind: 'agent',
      agentId: context.agent.id,
    },
    baseContent,
    content,
    note,
    versionActors: [agentVersionActor(context.agent.id, new Date().toISOString())],
  })
}

function clampLimit(input: number | null | undefined) {
  if (!input || !Number.isFinite(input)) return 50
  return Math.min(100, Math.max(1, Math.trunc(input)))
}

function parseCursor(cursor: string | null | undefined) {
  if (!cursor) return 0
  const parsed = Number.parseInt(cursor, 10)
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
}
