import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { connectedDocuments, notes } from '@/db/app-schema'
import { inList } from '@/db/lists'

// Hibernatable sockets need an explicit reply. 1006 means no close frame arrived.
export function replyToClose(socket: WebSocket, code: number, reason: string) {
  if (code === 1006 || socket.readyState === 3) return
  if (code >= 1000 && code < 5000 && ![1004, 1005, 1015].includes(code)) socket.close(code, reason)
  else socket.close()
}

// Rooms register before authorizing their first socket. A directory change
// should not start a Durable Object for every closed note below a folder.
export async function invalidationTargets({ workspaceId, noteIds }: { workspaceId?: string, noteIds?: string[] }) {
  if (noteIds && noteIds.length <= 1) return noteIds
  try {
    const rows = await db.select({ id: connectedDocuments.noteId }).from(connectedDocuments).where(and(
      workspaceId ? eq(connectedDocuments.workspaceId, workspaceId) : undefined,
      noteIds ? inList(connectedDocuments.noteId, noteIds) : undefined,
    ))
    return rows.map(row => row.id)
  } catch (error) {
    console.warn('Document index unavailable', error)
    if (noteIds) return noteIds
    // Never scan all notes for a single user. Active rooms also recheck access.
    if (!workspaceId) return []
    return (await db.select({ id: notes.id }).from(notes)
      .where(eq(notes.workspaceId, workspaceId))).map(row => row.id)
  }
}
