import type { Folder } from '@/lib/workspace/types'
import { fetchJson } from '@/lib/http'

export function createFolder(workspaceId: string, parentFolderId: string | null) {
  return fetchJson<Folder>(`/api/workspaces/${workspaceId}/folders`, {
    body: JSON.stringify({ parentFolderId }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}

export function renameFolder(workspaceId: string, folderId: string, name: string) {
  return updateFolder(workspaceId, folderId, { name })
}

export async function deleteFolder(workspaceId: string, folderId: string) {
  await updateFolder(workspaceId, folderId, { trashed: true })
}

export function restoreFolder(workspaceId: string, folderId: string) {
  return updateFolder(workspaceId, folderId, { trashed: false })
}

export async function permanentlyDeleteFolder(workspaceId: string, folderId: string) {
  const response = await fetch(folderPath(workspaceId, folderId), { method: 'DELETE' })

  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.error === 'string' ? error.error : `Request failed: ${response.status}`)
  }
}

export function moveFolder(workspaceId: string, folderId: string, parentFolderId: string | null) {
  return updateFolder(workspaceId, folderId, { parentFolderId })
}

export function updateFolderFavorite(workspaceId: string, folderId: string, favorite: boolean) {
  return fetchJson<Folder>(`/api/workspaces/${workspaceId}/favorites`, {
    body: JSON.stringify({ resourceId: folderId, resourceType: 'folder' }),
    headers: { 'Content-Type': 'application/json' },
    method: favorite ? 'PUT' : 'DELETE',
  })
}

function updateFolder(
  workspaceId: string,
  folderId: string,
  input: { name?: string; parentFolderId?: string | null; trashed?: boolean },
) {
  return fetchJson<Folder>(folderPath(workspaceId, folderId), {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

function folderPath(workspaceId: string, folderId: string) {
  return `/api/workspaces/${workspaceId}/folders/${folderId}`
}
