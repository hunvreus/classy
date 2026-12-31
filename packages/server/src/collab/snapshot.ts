import { toTextReplacement } from '@classy/contracts/merge'
import { entryRevision, noteWorkspace, type Transaction } from '@/db/operations'
import { eq, sql } from 'drizzle-orm'
import type * as Yjs from 'yjs'
import type { CollabStateResult } from './protocol'

import { db, transactionAt } from '@/db'
import { notes, noteStates } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'

// The Node websocket adapter loads the CommonJS build. Use that same Yjs
// instance for its rooms instead of mixing two sets of Yjs constructors.
let runtime: typeof Yjs | undefined

export function setYjsRuntime(Y: typeof Yjs) {
  runtime = Y
}

export async function loadYjs() {
  return runtime ??= await import('yjs')
}

export async function captureSnapshot(doc: Yjs.Doc) {
  // Live Node rooms set runtime before accepting connections, so the bytes
  // and text are captured synchronously with the list of contributors.
  const Y = runtime ?? await loadYjs()
  return { content: doc.getText('content').toString(), encoded: Buffer.from(Y.encodeStateAsUpdate(doc)) }
}

export async function readRoomState(doc: Yjs.Doc, includeState = false): Promise<CollabStateResult> {
  if (!includeState) return { status: 'active', content: doc.getText('content').toString() }
  const { content, encoded } = await captureSnapshot(doc)
  return { status: 'active', content, initialState: encoded.toString('base64url') }
}

function decode(Y: typeof Yjs, stored: Buffer | null) {
  if (!stored) return null
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, stored)
    return doc
  } catch {
    doc.destroy()
    return null
  }
}

// An inactive reference rewrite must preserve Y.Text identities outside
// the changed ranges. Never apply it to a different document revision.
export async function projectContent(
  stored: Buffer,
  expected: string,
  content: string,
  replacements?: ReadonlyArray<{ from: number; to: number; newText: string }>,
) {
  const Y = await loadYjs()
  const prior = decode(Y, stored)
  const doc = prior ?? new Y.Doc()
  try {
    const text = doc.getText('content')
    const before = text.toString()
    if (prior && before !== expected) return null
    const changes = prior && replacements ? [...replacements].sort((a, b) => b.from - a.from) : [toTextReplacement(before, content)]
    doc.transact(() => {
      for (const { from, to, newText } of changes) {
        if (to > from) text.delete(from, to - from)
        if (newText) text.insert(from, newText)
      }
    })
    if (text.toString() !== content) throw new Error('Collaboration state differs from the saved content')
    return Buffer.from(Y.encodeStateAsUpdate(doc))
  } finally {
    doc.destroy()
  }
}

async function readSnapshot(reader: Pick<Transaction, 'select'>, noteId: string, Y: typeof Yjs) {
  const [row] = await reader
    .select({ content: notes.content, stored: noteStates.ydoc })
    .from(notes)
    .leftJoin(noteStates, eq(notes.id, noteStates.noteId))
    .where(eq(notes.id, noteId))
  if (!row) throw new ApiError(404, 'Note not found')
  return readCheckpoint(Y, row.stored) ?? { content: row.content, encoded: null }
}

function readCheckpoint(Y: typeof Yjs, stored: Buffer | null) {
  if (!stored) return
  const doc = decode(Y, stored)
  if (!doc) return
  try {
    return { content: doc.getText('content').toString(), encoded: stored }
  } finally {
    doc.destroy()
  }
}

export async function initialDocState(content: string) {
  const Y = await loadYjs()
  const doc = new Y.Doc()
  try {
    doc.getText('content').insert(0, content)
    return Buffer.from(Y.encodeStateAsUpdate(doc))
  } finally {
    doc.destroy()
  }
}

export async function loadOrCreateDocState(noteId: string) {
  return (await loadOrCreateSnapshot(noteId)).encoded
}

export async function loadOrCreateSnapshot(noteId: string, checkpoint?: Buffer | null) {
  const Y = await loadYjs()
  // A valid shared document is authoritative even if the Markdown projection
  // is behind. Only missing or undecodable snapshots can be bootstrapped.
  const snapshot = checkpoint === undefined ? await readSnapshot(db, noteId, Y) : readCheckpoint(Y, checkpoint)
  if (snapshot?.encoded) return snapshot

  const workspace = noteWorkspace(noteId)
  const basis = sql`select json_array(
    ${entryRevision(workspace, [noteId])},
    (select updated_at from note_states where note_id = ${noteId})
  ) as revision`
  return transactionAt(basis, async tx => {
    const current = await readSnapshot(tx, noteId, Y)
    if (current.encoded) return current
    const ydoc = await initialDocState(current.content)
    const updatedAt = new Date().toISOString()
    await tx.insert(noteStates).values({ noteId, ydoc, updatedAt })
      .onConflictDoUpdate({ target: noteStates.noteId, set: { ydoc, updatedAt } })
    return { content: current.content, encoded: ydoc }
  })
}
