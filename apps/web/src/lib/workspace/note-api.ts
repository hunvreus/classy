import type { Note, NoteHistoryVersion, WorkspaceUser } from '@/lib/workspace/types'
import type { CollabSession } from '@/lib/collab/api'
import { accountId } from '@/lib/offline/storage'
import { fetchJson } from '@/lib/http'

export type NoteActivityEvent = {
  id: string
  workspaceId: string
  type:
    | 'note.created'
    | 'note.renamed'
    | 'note.moved'
    | 'note.locked'
    | 'note.unlocked'
    | 'note.trashed'
    | 'note.restored'
    | 'note.duplicated'
    | 'share.created'
    | 'share.updated'
    | 'share.removed'
    | 'ref.rewritten'
    | 'ref.rewrite_conflict'
  resourceType: string | null
  resourceId: string | null
  parentResourceType: string | null
  parentResourceId: string | null
  data: Record<string, unknown>
  createdAt: string
  actor: WorkspaceUser | null
}

export type NoteRefItem = {
  id: string
  kind: string
  rawHref: string
  resolvedPath: string | null
  target: {
    id: string
    name: string
    type: 'external' | 'file' | 'note' | 'unresolved'
    url: string | null
  }
}

export type NoteRefs = {
  backlinks: Array<{
    note: {
      id: string
      name: string
      path: string
      url: string
    }
    refs: Array<NoteRefItem>
  }>
  outbound: Array<NoteRefItem>
}

export function createNote(workspaceId: string, parentFolderId: string | null) {
  const owner = accountId()
  return fetchJson<Note & { session?: CollabSession }>(`/api/workspaces/${workspaceId}/notes`, {
    body: JSON.stringify({ parentFolderId, includeSession: !!owner }),
    headers: { 'Content-Type': 'application/json', ...(owner && { 'X-Classy-Account': owner }) },
    method: 'POST',
  })
}

export function loadNote(workspaceId: string, noteId: string) {
  return fetchJson<Note>(notePath(workspaceId, noteId))
}

export function loadNoteHistory(workspaceId: string, noteId: string) {
  return fetchJson<{ history: Array<NoteHistoryVersion> }>(noteActionPath(workspaceId, noteId, 'history'))
}

export function loadNoteEvents(workspaceId: string, noteId: string) {
  return fetchJson<{
    events: Array<NoteActivityEvent>
    viewers: Array<{ id: string; name: string; image: string | null; viewedAt: string }>
  }>(noteActionPath(workspaceId, noteId, 'events'))
}

export function loadFileRefs(workspaceId: string, fileId: string) {
  return fetchJson<NoteRefs>(`/api/workspaces/${workspaceId}/files/${fileId}/refs`)
}

export function loadNoteRefs(workspaceId: string, noteId: string) {
  return fetchJson<NoteRefs>(noteActionPath(workspaceId, noteId, 'refs'))
}

export function duplicateNote(workspaceId: string, noteId: string) {
  return fetchJson<Note>(noteActionPath(workspaceId, noteId, 'duplicate'), {
    method: 'POST',
  })
}

export function updateNoteLock(workspaceId: string, noteId: string, locked: boolean) {
  return updateNote(workspaceId, noteId, { locked })
}

export function deleteNote(workspaceId: string, noteId: string) {
  return updateNote(workspaceId, noteId, { trashed: true })
}

export function restoreNote(workspaceId: string, noteId: string) {
  return updateNote(workspaceId, noteId, { trashed: false })
}

export async function permanentlyDeleteNote(workspaceId: string, noteId: string) {
  const response = await fetch(notePath(workspaceId, noteId), { method: 'DELETE' })

  if (!response.ok) {
    const error = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(typeof error?.error === 'string' ? error.error : `Request failed: ${response.status}`)
  }
}

export function moveNote(workspaceId: string, noteId: string, parentFolderId: string | null) {
  return updateNote(workspaceId, noteId, { parentFolderId })
}

export function updateNoteFavorite(workspaceId: string, noteId: string, favorite: boolean) {
  return fetchJson<Note>(`/api/workspaces/${workspaceId}/favorites`, {
    body: JSON.stringify({ resourceId: noteId, resourceType: 'note' }),
    headers: { 'Content-Type': 'application/json' },
    method: favorite ? 'PUT' : 'DELETE',
  })
}

function updateNote(
  workspaceId: string,
  noteId: string,
  input: { content?: string; locked?: boolean; parentFolderId?: string | null; trashed?: boolean },
) {
  return fetchJson<Note>(notePath(workspaceId, noteId), {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

function notePath(workspaceId: string, noteId: string) {
  return `/api/workspaces/${workspaceId}/notes/${noteId}`
}

function noteActionPath(workspaceId: string, noteId: string, action: string) {
  return `${notePath(workspaceId, noteId)}/${action}`
}
