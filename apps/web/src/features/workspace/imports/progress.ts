import { queueUpload } from '@/lib/offline/uploads'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { listWorkspaceImports } from '@/lib/imports/api'
import { queryKeys } from '@/lib/query'
import { getHttpErrorDisplay, HttpError, isAbortError } from '@/lib/http'
import { uploadFeedback } from '@/lib/uploads/feedback'
import { uploadWorkspaceFiles } from '@/lib/uploads/api'
import type { Folder } from '@/lib/workspace/types'

export function startSidebarUpload(input: {
  destinationFolderId: string | null
  destinationLabel: string
  files: Array<File>
  queryClient: QueryClient
  workspaceId: string
}) {
  if (!navigator.onLine) {
    return queueUpload(input.workspaceId, input.destinationFolderId, input.files).then(() => {
      toast.success('Files saved for upload when online')
    }, () => toast.error('Could not save files offline. Check available storage.'))
  }
  const promise = uploadWorkspaceFiles(input.workspaceId, {
    destinationFolderId: input.destinationFolderId,
    files: input.files,
  })
  const toastId = `sidebar-upload:${crypto.randomUUID()}`

  toast.loading(uploadLoadingMessage(input.files, input.destinationLabel), {
    id: toastId,
  })

  void promise.then((result) => {
    invalidateImportQueries(input.queryClient, input.workspaceId)
    const { type, title, description } = uploadFeedback(result)
    toast[type](title, { id: toastId, description })
  }, (error) => {
    invalidateImportQueries(input.queryClient, input.workspaceId)
    if (isAbortError(error)) {
      toast.dismiss(toastId)
      return
    }
    const { description, requestId } = getHttpErrorDisplay(error)
    const reason = error instanceof HttpError && error.status === 413
      ? 'Choose smaller files or upload fewer at a time.'
      : description
    toast.error('Upload failed', {
      id: toastId,
      description: requestId ? `${reason} Request ID: ${requestId}` : reason,
    })
  })
  return promise
}

export async function waitForImportCompletion(workspaceId: string, importId: string) {
  const startedAt = Date.now()
  const timeoutMs = 10 * 60 * 1000

  while (Date.now() - startedAt < timeoutMs) {
    const { imports } = await listWorkspaceImports(workspaceId)
    const row = imports.find((item) => item.id === importId)

    if (row?.status === 'done') {
      return row
    }
    if (row?.status === 'failed') {
      throw new Error(row.error || 'Import failed.')
    }
    await new Promise((resolve) => window.setTimeout(resolve, 2500))
  }

  throw new Error('Import is still running. Check import history for status.')
}

export function importDestinationLabel(folders: Array<Folder>, destinationFolderId: string | null) {
  if (!destinationFolderId) {
    return 'Root'
  }

  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const folder = folderById.get(destinationFolderId)
  if (!folder) {
    return 'the selected folder'
  }

  const names = [folder.name]
  let cursorId = folder.parentFolderId
  const seen = new Set<string>()
  while (cursorId && !seen.has(cursorId)) {
    seen.add(cursorId)
    const parent = folderById.get(cursorId)
    if (!parent) break
    names.unshift(parent.name)
    cursorId = parent.parentFolderId
  }
  return names.join(' / ')
}

function uploadLoadingMessage(files: Array<File>, destination: string) {
  const count = files.length
  const subject = count === 1
    ? `Uploading "${files[0]?.name ?? 'file'}"`
    : `Uploading ${count} files`
  return `${subject} into ${destination}...`
}

function invalidateImportQueries(queryClient: QueryClient, workspaceId: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceImports(workspaceId) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
}
