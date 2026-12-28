import type { FileAsset } from '@/lib/workspace/types'
import { fetchJson } from '@/lib/http'

export function updateFileFavorite(workspaceId: string, fileId: string, favorite: boolean) {
  return fetchJson<FileAsset>(`/api/workspaces/${workspaceId}/favorites`, {
    body: JSON.stringify({ resourceId: fileId, resourceType: 'file' }),
    headers: { 'Content-Type': 'application/json' },
    method: favorite ? 'PUT' : 'DELETE',
  })
}

export function renameFile(workspaceId: string, fileId: string, name: string) {
  return updateFile(workspaceId, fileId, { name })
}

export function moveFile(workspaceId: string, fileId: string, parentFolderId: string | null) {
  return updateFile(workspaceId, fileId, { parentFolderId })
}

export function loadTrashedFile(workspaceId: string, fileId: string) {
  return fetchJson<FileAsset>(`/api/workspaces/${workspaceId}/trash?fileId=${encodeURIComponent(fileId)}`)
}

export function fileContentUrl(workspaceId: string, fileId: string) {
  return `/api/workspaces/${workspaceId}/files/${fileId}/content`
}

export async function deleteWorkspaceFile(workspaceId: string, fileId: string) {
  await updateFile(workspaceId, fileId, { trashed: true })
}

export async function permanentlyDeleteWorkspaceFile(workspaceId: string, fileId: string) {
  const response = await fetch(`/api/workspaces/${workspaceId}/files/${fileId}`, { method: 'DELETE' })

  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.error === 'string' ? error.error : `Request failed: ${response.status}`)
  }
}

export function restoreWorkspaceFile(workspaceId: string, fileId: string) {
  return updateFile(workspaceId, fileId, { trashed: false })
}

function updateFile(
  workspaceId: string,
  fileId: string,
  input: { name?: string; parentFolderId?: string | null; trashed?: boolean },
) {
  return fetchJson<FileAsset>(`/api/workspaces/${workspaceId}/files/${fileId}`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}
