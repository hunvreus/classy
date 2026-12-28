import { fetchJson } from '@/lib/http'

export type ExportArtifact = {
  id: string
  workspaceId: string
  createdByUserId: string
  jobId: string | null
  scope: 'workspace' | 'folder' | 'note'
  resourceType: string | null
  resourceId: string | null
  name: string
  format: 'markdown' | 'html'
  status: 'queued' | 'running' | 'done' | 'failed' | 'expired' | 'canceled'
  options: {
    includeFiles?: boolean
  }
  storageKey: string | null
  size: number | null
  error: string | null
  expiresAt: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export type UserExport = {
  export: ExportArtifact
  resource: {
    parentPath: string | null
  }
  workspace: {
    accessible: boolean
    id: string
    name: string
    handle: string
    image: string | null
  }
}

export function listUserExports() {
  return fetchJson<{ exports: Array<UserExport> }>('/api/user/exports')
}

export function createWorkspaceExport(
  workspaceId: string,
  input: {
    format?: 'markdown' | 'html'
    includeFiles?: boolean
    resourceId?: string | null
    scope: 'workspace' | 'folder' | 'note'
  },
) {
  return fetchJson<ExportArtifact>(`/api/workspaces/${workspaceId}/exports`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}

export function exportDownloadUrl(exportArtifact: ExportArtifact) {
  return `/api/workspaces/${exportArtifact.workspaceId}/exports/${exportArtifact.id}/content`
}
