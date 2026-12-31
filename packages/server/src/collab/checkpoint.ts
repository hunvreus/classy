import { eq, sql, type SQL } from 'drizzle-orm'

import { transactionWithSnapshot } from '@/db'
import { notes, noteStates } from '@/db/app-schema'
import { updateOutline } from '@/db/note-outlines'
import { entryRevision, type Transaction } from '@/db/operations'
import { deriveNoteName } from '@/lib/workspace/names'
import type { ActorRef } from '@/server/actors'
import { publishSettledText } from '@/server/agents/events'
import { ApiError } from '@/server/api-error'
import { rewriteGuard } from './access'
import { indexCheckpoint } from '@/server/refs/indexing'
import { queueRename } from '@/server/refs/queue'
import { availableEntryName } from '@/server/workspace/names'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { agentVersionActor, maybeInsertEditVersion, userVersionActor, type VersionActorInput } from '@/server/workspace/history'
import { insertEditBufferRows, type VersionEditInput } from '@/server/workspace/version-attribution'
import type { Rewrite } from './invalidation'
import { projectContent } from './snapshot'

type Note = typeof notes.$inferSelect
type Checkpoint = { actor: ActorRef; content: string } & (
  | {
    kind: 'document'
    noteId: string
    encoded: Buffer
    actors: VersionActorInput[]
    edits: VersionEditInput[]
    expectedContent?: string
    forceVersion?: boolean
    trigger?: string
  }
  | {
    kind: 'rewrite'
    base: Pick<Note, 'id' | 'content' | 'name' | 'updatedAt'>
    lease?: Rewrite['lease']
    replacements: Rewrite['replacements']
  }
)

// A plain edit depends only on its own note. If either document can contain
// links or the title changes, also guard the workspace paths and sibling names.
function checkpointRevision(noteId: string, plainTitle: string | null, guard: SQL) {
  const structure = entryRevision(sql`n.workspace_id`, [noteId])
  const revision = plainTitle === null ? structure : sql`case
    when n.name = ${plainTitle} and instr(n.content, '[') = 0
    then coalesce((select max(revision) from workspace_changes
      where workspace_id = n.workspace_id and kind = 'note' and entry_id = n.id), 0)
    else ${structure} end`
  return sql`select json_array(
    n.workspace_id, n.updated_at, n.locked, n.deleted_at, ${revision},
    (select updated_at from note_states where note_id = n.id),
    (select id from note_versions where note_id = n.id order by number desc limit 1),
    (select count(*) from note_edit_buffers where note_id = n.id)
  ) as revision from notes n where n.id = ${noteId}${guard}`
}

async function prepare(tx: Transaction, note: Note, input: Checkpoint, updatedAt: string, desired: string) {
  if (input.kind === 'document') {
    if (input.expectedContent !== undefined && note.content !== input.expectedContent) {
      throw new ApiError(409, 'Stored document changed', undefined, 'stale_base')
    }
    if (desired === note.name) return { name: note.name, encoded: input.encoded, actors: input.actors }
    const name = await availableEntryName(tx, note, 'note', desired, note.id)
    return { name, encoded: input.encoded, actors: input.actors }
  }

  // Only project the ranges that were matched in this exact source revision.
  const { base, actor } = input
  if (note.content !== base.content || note.name !== base.name || note.updatedAt !== base.updatedAt) return null
  const state = await tx.query.noteStates.findFirst({
    where: eq(noteStates.noteId, note.id), columns: { ydoc: true },
  })
  const encoded = state ? await projectContent(state.ydoc, note.content, input.content, input.replacements) : null
  if (state && !encoded) return null
  const author = actor.kind === 'agent'
    ? agentVersionActor(actor.agentId, updatedAt)
    : userVersionActor(actor.userId, updatedAt)
  return { name: note.name, encoded, actors: [author] }
}

// A closed-note rewrite and a live save own the same durable state. Publish
// notifications only after the content, Yjs, links and history commit together.
export async function commitCheckpoint(input: Checkpoint) {
  const { content, actor } = input
  const noteId = input.kind === 'document' ? input.noteId : input.base.id
  const updatedAt = new Date().toISOString()
  const desired = input.kind === 'document' ? deriveNoteName(content) : input.base.name
  // A link repair is a new write. A lease takeover or a revoked membership
  // between planning and the D1 batch must invalidate this snapshot.
  const guard = input.kind === 'rewrite' ? sql` and ${rewriteGuard(noteId, actor, input.lease)}` : sql.empty()
  const revision = checkpointRevision(noteId, input.kind === 'document' && !content.includes('[') ? desired : null, guard)
  const read = async (tx: Transaction) => {
    const [row] = await tx.select({
      note: notes,
      revision: sql<string | null>`(${revision})`,
      latestCreatedAt: sql<string | null>`(select created_at from note_versions
        where note_id = ${noteId} order by number desc limit 1)`,
    }).from(notes).where(eq(notes.id, noteId))
    return row
  }
  const result = await transactionWithSnapshot(revision, read, async (tx, row) => {
    if (!row || row.revision === null) return null
    const { note, latestCreatedAt } = row
    if (note.locked && input.kind === 'document' && input.expectedContent !== undefined) {
      throw new ApiError(409, 'Note is locked')
    }
    if (note.deletedAt || note.locked) return null
    const prepared = await prepare(tx, note, input, updatedAt, desired)
    if (!prepared) return null
    const { name, encoded, actors } = prepared
    if (encoded) {
      await tx.insert(noteStates).values({ noteId, ydoc: encoded, updatedAt }).onConflictDoUpdate({
        target: noteStates.noteId, set: { ydoc: encoded, updatedAt },
        setWhere: sql`${noteStates.ydoc} is not excluded.ydoc`,
      })
    }
    const contentChanged = note.content !== content
    const nameChanged = note.name !== name
    if (!contentChanged && !nameChanged) return { changed: false as const, versionId: null }

    const next = { ...note, name, content, updatedAt }
    const notifyRefs = await indexCheckpoint(tx, note, next)
    if (contentChanged) await updateOutline(tx, next)
    await tx.update(notes).set({ name, content, updatedAt }).where(eq(notes.id, noteId))
    const options = input.kind === 'document' ? input : undefined
    const versionId = await maybeInsertEditVersion(tx, {
      noteId, name, content, actors, latestCreatedAt, createdAt: updatedAt, edits: options?.edits,
      force: options?.forceVersion, trigger: options?.trigger,
    })
    if (!versionId && options?.edits.length) {
      await insertEditBufferRows(tx, { edits: options.edits, noteId, workspaceId: note.workspaceId })
    }
    if (nameChanged) await queueRename(tx, { workspaceId: note.workspaceId, noteId, name, actor })
    return { changed: true as const, next, contentChanged, nameChanged, notifyRefs, versionId }
  })
  if (!result?.changed) return result
  const { next, nameChanged, versionId } = result
  if (result.contentChanged) publishSettledText(next, actor)
  result.notifyRefs?.()
  publishWorkspaceEvent(nameChanged
    ? { type: 'entries.invalidate', noteId, workspaceId: next.workspaceId }
    : { type: 'entry.content', noteId, workspaceId: next.workspaceId, updatedAt: next.updatedAt })
  return { changed: true as const, next, nameChanged, versionId }
}
