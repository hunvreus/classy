import { toCollabUser, type CollabUserInput } from '@/lib/collab/presence'
import { getCollabSessionData } from './session'
import { issueCollabToken } from './token'

// Creation and ordinary opens use the same post-commit permission check and
// canonical checkpoint. A read-only session never carries a write token.
export async function openCollabSession(user: CollabUserInput, noteId: string) {
  const { noteId: resolved, locked, ...snapshot } = await getCollabSessionData(user.id, noteId)
  if (locked) return { ...snapshot, locked: true as const }
  return {
    ...snapshot,
    locked: false as const,
    token: issueCollabToken({ userId: user.id, noteId: resolved, room: snapshot.room, access: 'write' }),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: toCollabUser(user),
  }
}
