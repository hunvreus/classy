import { fetchJson } from '@/lib/http'
import type { ImportArtifact } from '@/lib/imports/api'

export type WorkspaceUploadResult = {
  counts: ImportArtifact['counts']
  report: ImportArtifact['report']
  created: Array<{ kind: 'note' | 'file'; id: string }>
}

export function uploadWorkspaceFiles(
  workspaceId: string,
  input: {
    destinationFolderId: string | null
    files: Array<File>
  },
) {
  const body = new FormData()
  body.set('destinationFolderId', input.destinationFolderId ?? '')
  for (const file of input.files) {
    body.append('files', file)
  }
  return fetchJson<WorkspaceUploadResult>(`/api/workspaces/${workspaceId}/uploads`, {
    body,
    method: 'POST',
  })
}
