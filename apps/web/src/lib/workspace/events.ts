import type { Folder, NoteMetadata } from '@/lib/workspace/types'

export const workspaceEventTypes = [
  'entry.created',
  'entry.updated',
  'entry.content',
  'entry.restored',
  'entry.removed',
  'entries.invalidate',
  'comments.invalidate',
  'refs.invalidate',
  'activity.invalidate',
] as const

export type WorkspaceEvent =
  | {
      type: 'entry.created' | 'entry.updated' | 'entry.restored'
      entryType: 'folder'
      entry: Folder
      workspaceId: string
    }
  | {
      type: 'entry.created' | 'entry.updated' | 'entry.restored'
      entryType: 'note'
      entry: NoteMetadata
      workspaceId: string
    }
  | {
      type: 'entry.removed'
      entryType: 'folder' | 'note'
      id: string
      workspaceId: string
    }
  | {
      type: 'entry.content'
      noteId: string
      workspaceId: string
      updatedAt: string
    }
  | {
      type: 'entries.invalidate'
      noteId?: string
      workspaceId: string
    }
  | {
      type: 'comments.invalidate'
      noteId?: string
      workspaceId: string
    }
  | {
      type: 'refs.invalidate'
      noteIds?: string[]
      workspaceId: string
    }
  | {
      type: 'activity.invalidate'
      noteId?: string
      workspaceId: string
    }

/**
 * Parses event-stream JSON into the app workspace event contract.
 * Output is intentionally shallow-validated because event payloads are produced by same-origin routes.
 */
export function parseWorkspaceEvent(data: string): WorkspaceEvent | null {
  try {
    const parsed = JSON.parse(data) as WorkspaceEvent
    return typeof parsed?.type === 'string' && typeof parsed.workspaceId === 'string'
      ? parsed
      : null
  } catch {
    return null
  }
}
