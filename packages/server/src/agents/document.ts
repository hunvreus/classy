import * as Y from 'yjs'
import { encodeYjsRelativePosition, YJS_RANGE_END_ASSOC, YJS_RANGE_START_ASSOC } from '@/lib/editor/yjs-anchors'
import { ApiError } from '@/server/api-error'
import { checkpointCollabNotes, readActiveCollabDocContent } from '@/server/collab/invalidation'
import { loadOrCreateDocState } from '@/server/collab/state'
import { commentRange, type SnapshotNote } from './edits'
import type { AgentOperation } from './requests'

type AgentDocument = { active: boolean; content: string }

async function withStoredText<T>(noteId: string, read: (text: Y.Text) => T) {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, await loadOrCreateDocState(noteId))
    return read(doc.getText('content'))
  } finally {
    doc.destroy()
  }
}

export async function readAgentDocument(noteId: string): Promise<AgentDocument> {
  const room = await readActiveCollabDocContent(noteId)
  if (room.status === 'active') return { active: true, content: room.content }
  return { active: false, content: await withStoredText(noteId, text => text.toString()) }
}

export async function resolveCommentAnchor(
  note: SnapshotNote,
  { active, content }: AgentDocument,
  anchor: Extract<AgentOperation, { type: 'comment.add' }>['anchor'],
) {
  const range = commentRange(note, content, anchor)
  // Relative positions need the live Yjs item IDs, even if a replacement has identical text.
  if (active) await checkpointCollabNotes(note.workspaceId, [note.id])
  return withStoredText(note.id, text => {
    if (text.toString() !== content) {
      throw new ApiError(409, 'Document changed while anchoring comment', undefined, 'stale_base')
    }
    return {
      anchorStart: encodeYjsRelativePosition(Y.createRelativePositionFromTypeIndex(text, range.from, YJS_RANGE_START_ASSOC)),
      anchorEnd: encodeYjsRelativePosition(Y.createRelativePositionFromTypeIndex(text, range.to, YJS_RANGE_END_ASSOC)),
      createdText: content.slice(range.from, range.to),
      range,
    }
  })
}
