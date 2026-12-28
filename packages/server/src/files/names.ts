import { extname } from 'node:path'
import type { db } from '@/db'
import { availableName } from '@/server/workspace/names'
import { sanitizeEntryName, truncateEntryName } from '@/lib/workspace/names'
import { folderPath } from '@/server/workspace/path'

export function availableFileName(
  reader: Pick<typeof db, 'select'>, workspaceId: string, parentFolderId: string | null, requested: string, excludeFileId?: string,
) {
  return availableName(reader, { workspaceId, parentFolderId }, 'file', fileCandidates(requested), excludeFileId)
}

export async function allocateFilePath(
  tx: Pick<typeof db, 'select' | 'query'>,
  workspaceId: string,
  parentFolderId: string | null,
  requested: string,
  excludeFileId?: string,
) {
  const name = await availableFileName(tx, workspaceId, parentFolderId, requested, excludeFileId)
  const parent = await folderPath(workspaceId, parentFolderId, tx)
  return { name, path: parent ? parent + '/' + name : name }
}

// Keep the extension out of the stem's byte budget. The allocator reserves
// space for both the extension and any collision suffix.
export function sanitizeFileName(value: string) {
  const name = value.replace(/[\\/]+/g, ' ').trim().replace(/[. ]+$/g, '')
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  return sanitizeEntryName(stem, 'file') + extension.toLowerCase()
}

function fileCandidates(fileName: string) {
  const extension = extname(fileName)
  const base = fileName.slice(0, fileName.length - extension.length)
  return (index: number) => truncateEntryName(base, index ? ` ${index}${extension}` : extension, 'file')
}

export function allocateFileName(fileName: string, existingNames: string[]) {
  const taken = new Set(existingNames.map(name => name.toLowerCase()))
  const candidate = fileCandidates(fileName)
  for (let index = 0; ; index++) {
    const name = candidate(index)
    if (!taken.has(name.toLowerCase())) return name
  }
}
