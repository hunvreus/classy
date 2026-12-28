import { inArray } from 'drizzle-orm'
import { db } from '@/db'
import { files } from '@/db/app-schema'
import { copyObject, deleteObject } from '@/server/storage/object-store'

export function revisionPrefix(workspaceId: string, fileId: string) {
  return `${workspaceId}/.revisions/${fileId}/`
}

export function newFileKey(workspaceId: string, fileId: string) {
  return revisionPrefix(workspaceId, fileId) + crypto.randomUUID()
}

// Old releases used the logical path, so a trashed row may still share its
// object with an active file. Check after the DB deletion, including trash.
export async function releaseFileObjects(keys: string[], renew?: () => Promise<void>) {
  const unique = [...new Set(keys)]
  let deleted = 0
  for (let i = 0; i < unique.length; i += 64) {
    const batch = unique.slice(i, i + 64)
    const rows = await db.select({ key: files.storageKey }).from(files).where(inArray(files.storageKey, batch))
    const retained = new Set(rows.map(row => row.key))
    for (const key of batch) {
      if (retained.has(key)) continue
      await renew?.()
      await deleteObject('uploads', key)
      deleted++
    }
  }
  return deleted
}

// Keep legacy bytes readable until the new key is committed. An ambiguous
// commit is safe because releaseFileObjects checks actual ownership first.
export async function moveFileObject<T>(
  oldKey: string,
  nextKey: string,
  operation: () => Promise<T>,
  release: (keys: string[]) => Promise<unknown> = releaseFileObjects,
) {
  if (oldKey === nextKey) return operation()
  await copyObject('uploads', oldKey, nextKey)
  let unused = nextKey
  try {
    const result = await operation()
    unused = oldKey
    return result
  } finally {
    // A failed cleanup can be retried by the orphan sweep.
    await release([unused]).catch(() => {})
  }
}
