import { toTextReplacement } from '@classy/contracts/merge'
import { eq } from 'drizzle-orm'
import type { Doc } from 'yjs'

import { db } from '@/db'
import { notes } from '@/db/app-schema'
import { ApiError } from '@/server/api'
import { agentActorRef, type ActorRef, userActorRef } from '@/server/actors'
import { canRewrite, roomEditors } from './access'
import { applyRefRewriteToActiveCollabDoc } from '@/server/collab/invalidation'
import { captureSnapshot, loadOrCreateDocState, loadYjs } from './snapshot'
import { commitCheckpoint } from './checkpoint'
import { runPendingRename } from '@/server/refs/rename'
import type { VersionActorInput } from '@/server/workspace/history'
import { versionEdit, type VersionEditInput } from '@/server/workspace/version-attribution'

export { loadOrCreateDocState, setYjsRuntime } from './snapshot'

type NoteRow = typeof notes.$inferSelect

export async function writeNoteDocContent(input: {
  rewrite?: typeof applyRefRewriteToActiveCollabDoc
  actor: ActorRef
  note: NoteRow
  baseContent: string
  content: string
  versionActors: Array<VersionActorInput>
}) {
  if (input.note.locked) throw new ApiError(409, 'Note is locked')
  const replacement = toTextReplacement(input.baseContent, input.content)
  const collabResult = await (input.rewrite ?? applyRefRewriteToActiveCollabDoc)({
    actor: input.actor,
    noteId: input.note.id,
    replacements: [replacement],
    expectedContent: input.baseContent,
  })

  if (collabResult.status === 'conflict') {
    throw new ApiError(409, 'Live document changed', undefined, 'stale_base')
  }

  if (collabResult.status === 'applied') {
    return readAfterWrite(input.note.id)
  }

  const Y = await loadYjs()
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, await loadOrCreateDocState(input.note.id))
    const ytext = doc.getText('content')
    if (ytext.toString() !== input.baseContent) {
      throw new ApiError(409, 'Stored document changed', undefined, 'stale_base')
    }

    const changed = input.baseContent !== input.content
    if (changed) {
      doc.transact(() => {
        ytext.delete(replacement.from, replacement.to - replacement.from)
        ytext.insert(replacement.from, replacement.newText)
      })
    }
    const edits = changed ? [versionEdit(input.actor, replacement, 0)] : []
    const result = await flushDocState(input.note.id, doc, input.versionActors, edits, {
      forceVersion: changed, trigger: 'edit', expectedContent: input.baseContent,
    })
    if (result.rejected) throw new ApiError(409, 'Note is no longer writable')
    return readAfterWrite(input.note.id)
  } finally {
    doc.destroy()
  }
}

// Both write paths check the base before applying and only acknowledge a
// durable flush. A subsequent writer may have advanced the row by this read.
async function readAfterWrite(id: string) {
  const row = await db.query.notes.findFirst({ where: eq(notes.id, id) })
  if (!row || row.deletedAt || row.locked) {
    throw new ApiError(409, 'Document is no longer writable', undefined, 'stale_base')
  }
  return row
}

type SaveOptions = {
  forceVersion?: boolean
  trigger?: string
  expectedContent?: string
  deferRewrite?: (rewrite: () => Promise<void>) => void
}

function author(actor?: VersionActorInput): ActorRef | null {
  if (!actor) return null
  if (actor.kind === 'agent' || actor.agentId) return actor.agentId ? agentActorRef(actor.agentId) : null
  return actor.userId ? userActorRef(actor.userId) : null
}

type SaveResult = { changed: boolean; versionId: string | null; rejected?: boolean }
const rejected: SaveResult = { changed: false, versionId: null, rejected: true }

// Standalone writes have no room admission. Capture the bytes before the
// first asynchronous permission check, together with their exact authors.
export async function flushDocState(
  noteId: string, doc: Doc, actors: VersionActorInput[] = [], edits: VersionEditInput[] = [], options: SaveOptions = {},
) {
  const snapshot = await captureSnapshot(doc)
  const editors = await roomEditors(noteId, actors.flatMap(actor => actor.userId ? [actor.userId] : []))
  for (const actor of actors) {
    const ref = author(actor)
    if (!ref || !await canRewrite(noteId, ref, editors)) return rejected
  }
  return save(noteId, snapshot, actors, edits, options)
}

// Only the two room writers call this. Each change was authorized before it
// entered the shared Y.Doc. A later revocation governs subsequent messages.
export async function flushRoomState(
  noteId: string, doc: Doc, actors: VersionActorInput[], edits: VersionEditInput[], options: SaveOptions,
) {
  return save(noteId, await captureSnapshot(doc), actors, edits, options)
}

async function save(
  noteId: string, { content, encoded }: Awaited<ReturnType<typeof captureSnapshot>>,
  actors: VersionActorInput[], edits: VersionEditInput[], options: SaveOptions,
): Promise<SaveResult> {
  const actor = author(actors[0])
  if (!actor) return rejected
  const saved = await commitCheckpoint({
    kind: 'document', actor, noteId, encoded, content, actors, edits,
    forceVersion: options.forceVersion, trigger: options.trigger, expectedContent: options.expectedContent,
  })
  if (!saved) return rejected
  // An identical retry may follow a lost response after a committed rename.
  if (!saved.changed || saved.nameChanged) {
    // A rename can write into another room, which may itself reference this
    // one. Never wait on the other room while holding a serialized writer.
    const rewrite = () => runPendingRename('note', noteId)
    if (options.deferRewrite) options.deferRewrite(rewrite)
    else await rewrite()
  }

  return { changed: saved.changed, versionId: saved.versionId }
}

export async function applyStateUpdate(doc: Doc, update: Uint8Array) {
  const Y = await loadYjs()
  Y.applyUpdate(doc, update)
}
