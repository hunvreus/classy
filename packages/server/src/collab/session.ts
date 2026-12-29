import { readActiveCollabDocContent } from '@/server/collab/invalidation'
import { loadOrCreateSnapshot } from '@/server/collab/snapshot'
import { collabEndpoint, getRoomName } from '@/server/collab/room'
import { hasRequiredAccess, requireNoteCheckpoint } from '@/server/workspace/permissions'

export type CollabSessionData = {
  endpoint: string
  room: string
  noteId: string
  initialState: string
  initialContent: string
  locked: boolean
}

export async function getCollabSessionData(userId: string, noteId: string): Promise<CollabSessionData> {
  const { note, accessLevel } = await requireNoteCheckpoint(userId, noteId)
  const canWrite = hasRequiredAccess(accessLevel, 'edit')
  return {
    endpoint: collabEndpoint(process.env.BETTER_AUTH_URL ?? 'http://127.0.0.1:1234', process.env.COLLAB_WS_URL),
    room: getRoomName(note.id),
    noteId: note.id,
    locked: note.locked || !canWrite,
    ...await initialSnapshot(note.id, note.checkpoint, !note.locked && !canWrite),
  }
}

// Readers have no socket to catch up with unflushed edits. A locked note
// already has a final checkpoint from the lock operation.
async function initialSnapshot(noteId: string, checkpoint: Buffer | null, readLive: boolean) {
  if (readLive) {
    const room = await readActiveCollabDocContent(noteId, { includeState: true })
    if (room.status === 'active' && room.initialState) {
      return { initialContent: room.content, initialState: room.initialState }
    }
  }
  // The last editor may have checkpointed and left while the live read
  // was in flight. A reader has no socket to receive that last edit.
  const { content, encoded } = await loadOrCreateSnapshot(noteId, readLive ? undefined : checkpoint)
  return { initialContent: content, initialState: Buffer.from(encoded).toString('base64url') }
}
