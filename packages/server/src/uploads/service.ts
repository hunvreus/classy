import JSZip from 'jszip'

import { allocateFileName, sanitizeFileName } from '@/server/files/names'
import { ApiError } from '@/server/api-error'
import { applyImport } from '@/server/imports/apply'
import { buildObsidianImportPlan } from '@/server/imports/obsidian'
import { indexImportedEntries } from '@/server/refs/indexing'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { folderPath } from '@/server/workspace/path'
import { requireFolderAccess, requireWorkspaceMembership } from '@/server/workspace/permissions'

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const MAX_UPLOAD_FILES = 100

type UploadFilesInput = {
  destinationFolderId?: string | null
  files: Array<File>
  workspaceId: string
}

export async function uploadWorkspaceFilesForUser(userId: string, input: UploadFilesInput) {
  const destination = await requireUploadDestinationAccess(
    userId,
    input.workspaceId,
    input.destinationFolderId ?? null,
  )
  const { zipBytes, contentTypes } = await packageLooseFiles(input.files)
  const parsedPlan = await buildObsidianImportPlan(zipBytes, {
    includeAttachments: true,
    rewriteLinks: false,
  })
  const { allocation, counts, fileIds, warnings } = await applyImport({
    trigger: 'upload', workspaceId: input.workspaceId, userId, contentTypes, destination,
  }, parsedPlan)
  const created = [
    ...allocation.notes.map(({ id }) => ({ kind: 'note' as const, id })),
    ...fileIds.map(id => ({ kind: 'file' as const, id })),
  ]

  await indexImportedEntries(input.workspaceId, allocation, fileIds)
  publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: input.workspaceId })

  return {
    counts,
    report: { warnings },
    created,
  }
}

async function packageLooseFiles(inputFiles: Array<File>) {
  if (inputFiles.length === 0) {
    throw new ApiError(400, 'Choose one or more files')
  }
  if (inputFiles.length > MAX_UPLOAD_FILES) {
    throw new ApiError(400, `Upload supports up to ${MAX_UPLOAD_FILES} files at a time`)
  }

  const totalBytes = inputFiles.reduce((total, file) => total + file.size, 0)
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_UPLOAD_BYTES) {
    throw new ApiError(400, 'Upload is too large')
  }

  // The temporary ZIP loses the audio/video distinction for .webm.
  const contentTypes = new Map<string, string>()
  const archive = new JSZip()
  const usedNames: Array<string> = []
  for (const file of inputFiles) {
    const name = allocateFileName(sanitizeFileName(file.name), usedNames)
    usedNames.push(name)
    contentTypes.set(name, file.type)
    archive.file(name, await file.arrayBuffer())
  }
  return { zipBytes: Buffer.from(await archive.generateAsync({ type: 'uint8array' })), contentTypes }
}

async function requireUploadDestinationAccess(userId: string, workspaceId: string, destinationFolderId: string | null) {
  if (!destinationFolderId) {
    await requireWorkspaceMembership(userId, workspaceId)
    return { id: null, path: '' }
  }

  const { folder } = await requireFolderAccess(userId, destinationFolderId, 'edit')
  if (folder.workspaceId !== workspaceId) {
    throw new ApiError(404, 'Upload destination folder not found')
  }
  return { id: folder.id, path: await folderPath(workspaceId, folder.id) }
}
