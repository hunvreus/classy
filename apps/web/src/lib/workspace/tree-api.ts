import type { FileAsset, Folder, NoteMetadata, TrashItem, WorkspaceMetadata } from '@/lib/workspace/types'
import { fetchJson } from '@/lib/http'

export function loadWorkspaceById(workspaceId: string) {
  return fetchJson<WorkspaceMetadata>(`/api/workspaces/${workspaceId}`)
}

export function loadWorkspaceEntries(workspaceId: string) {
  return fetchJson<{ files: Array<FileAsset>; folders: Array<Folder>; notes: Array<NoteMetadata> }>(
    `/api/workspaces/${workspaceId}/entries`,
  )
}

export function loadWorkspaceTrash(workspaceId: string) {
  return fetchJson<{ items: Array<TrashItem> }>(`/api/workspaces/${workspaceId}/trash`)
}
