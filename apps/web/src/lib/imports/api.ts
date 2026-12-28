import type { ImportWarning } from '@classy/contracts/imports'
import { fetchJson } from '@/lib/http'

export type ImportSource = 'markdown' | 'obsidian'

export type ImportArtifact = {
  id: string
  workspaceId: string
  createdByUserId: string
  jobId: string | null
  source: ImportSource | 'files'
  originalFileName: string
  status: 'queued' | 'running' | 'done' | 'failed'
  destinationFolderId: string | null
  storageKey: string | null
  options: {
    includeAttachments?: boolean
    rewriteLinks?: boolean
  }
  counts: {
    attachments?: number
    folders?: number
    linksRewritten?: number
    notes?: number
    skipped?: number
    warnings?: number
  }
  report: {
    warnings?: ImportWarning[]
  }
  error: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export function listWorkspaceImports(workspaceId: string) {
  return fetchJson<{ imports: Array<ImportArtifact> }>(`/api/workspaces/${workspaceId}/imports`)
}

export function createWorkspaceImport(
  workspaceId: string,
  input: {
    destinationFolderId: string | null
    files: Array<File>
    includeAttachments: boolean
    rewriteLinks: boolean
    source: ImportSource
  },
) {
  const body = new FormData()
  body.set('source', input.source)
  body.set('destinationFolderId', input.destinationFolderId ?? '')
  body.set('includeAttachments', String(input.includeAttachments))
  body.set('rewriteLinks', String(input.rewriteLinks))
  for (const file of input.files) {
    body.append('files', file)
  }
  return fetchJson<ImportArtifact>(`/api/workspaces/${workspaceId}/imports`, {
    body,
    method: 'POST',
  })
}
