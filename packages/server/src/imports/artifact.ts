import { sanitizeEntryName } from '@/lib/workspace/names'
import { ApiError } from '@/server/api-error'

export type ImportSource = 'markdown' | 'obsidian'

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

export async function normalizeImportArtifact(source: ImportSource, inputFiles: Array<File>) {
  if (inputFiles.length === 0) {
    throw new ApiError(400, 'Import files are empty')
  }

  const totalBytes = inputFiles.reduce((total, file) => total + file.size, 0)
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_UPLOAD_BYTES) {
    throw new ApiError(400, 'Import is too large')
  }

  if (inputFiles.length !== 1 || !inputFiles[0]?.name.toLowerCase().endsWith('.zip')) {
    throw new ApiError(400, 'Upload a single zip file')
  }
  if (inputFiles[0].size === 0) {
    throw new ApiError(400, 'Import zip is empty')
  }

  return {
    bytes: Buffer.from(await inputFiles[0].arrayBuffer()),
    originalFileName: sanitizeEntryName(inputFiles[0].name, `${source}.zip`),
  }
}
