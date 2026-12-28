import { inList } from '@/db/lists'
import { releaseFileObjects } from '@/server/files/objects'
import { withLock } from '@/db/operations'
import { and, count, eq, inArray, isNotNull, sql } from 'drizzle-orm'

import { db } from '@/db'
import { files, folders, notes, visits } from '@/db/app-schema'
import { hardDeleteFolderTree } from '@/server/workspace/entry'

export type DeletedContentCleanupOptions = {
  now?: string
  retentionMs?: number
  workspaceIds?: Array<string>
}

export type DeletedContentCleanupResult = {
  fileObjectsDeleted: number
  filesDeleted: number
  foldersDeleted: number
  lockAcquired: boolean
  notesDeleted: number
}

type DeletedFolderRow = {
  deletedAt: string | null
  id: string
  parentFolderId: string | null
  workspaceId: string
}

const DEFAULT_DELETED_CONTENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const LOCK_NAME = 'classy.deleted-content.cleanup'

/**
 * Permanently purges workspace trash after the retention window.
 * Side effects: deletes old trashed notes/folders/files, note-owned cascade rows,
 * recent visits, and file objects.
 */
export async function cleanupDeletedWorkspaceContent(
  options: DeletedContentCleanupOptions = {},
): Promise<DeletedContentCleanupResult> {
  return withLock<DeletedContentCleanupResult>(LOCK_NAME, {
    fileObjectsDeleted: 0,
    filesDeleted: 0,
    foldersDeleted: 0,
    lockAcquired: false,
    notesDeleted: 0,
  }, async renew => {
    const cutoff = cutoffIso(options)
    const foldersDeleted = await deleteExpiredFolders(cutoff, options.workspaceIds, renew)
    await renew()
    const notesDeleted = await deleteExpiredNotes(cutoff, options.workspaceIds)
    await renew()
    const { filesDeleted, fileObjectsDeleted } = await deleteExpiredFiles(cutoff, options.workspaceIds, renew)

    return {
      fileObjectsDeleted,
      filesDeleted,
      foldersDeleted,
      lockAcquired: true,
      notesDeleted,
    }
  })
}

function cutoffIso(options: DeletedContentCleanupOptions) {
  const now = options.now ? Date.parse(options.now) : Date.now()
  const retentionMs = options.retentionMs ?? DEFAULT_DELETED_CONTENT_RETENTION_MS
  return new Date(now - retentionMs).toISOString()
}

async function deleteExpiredFolders(cutoff: string, workspaceIds: Array<string> | undefined, renew: () => Promise<void>) {
  const expiredRoots = await listExpiredFolderRoots(cutoff, workspaceIds)

  let deleted = 0
  for (const folder of expiredRoots) {
    await renew()
    if (folder.deletedAt && await hardDeleteFolderTree(folder.workspaceId, folder.id, folder.deletedAt)) deleted++
  }

  return deleted
}

async function listExpiredFolderRoots(cutoff: string, workspaceIds: Array<string> | undefined) {
  const rows = await db.query.folders.findMany({
    where: and(
      isNotNull(folders.deletedAt),
      sql`${folders.deletedAt} <= ${cutoff}`,
      workspaceIds ? inList(folders.workspaceId, workspaceIds) : undefined,
    ),
    columns: {
      deletedAt: true,
      id: true,
      parentFolderId: true,
      workspaceId: true,
    },
  })
  const byId = new Map(rows.map((folder) => [folder.id, folder]))
  const expiredIds = new Set(rows.map((folder) => folder.id))

  return rows.filter((folder) => !hasExpiredAncestor(folder, byId, expiredIds))
}

function hasExpiredAncestor(
  folder: DeletedFolderRow,
  expiredById: Map<string, DeletedFolderRow>,
  expiredIds: Set<string>,
) {
  const seen = new Set<string>()
  let parentId = folder.parentFolderId

  while (parentId) {
    if (expiredIds.has(parentId)) {
      return true
    }
    if (seen.has(parentId)) {
      return false
    }
    seen.add(parentId)
    parentId = expiredById.get(parentId)?.parentFolderId ?? null
  }

  return false
}

async function deleteExpiredNotes(cutoff: string, workspaceIds: Array<string> | undefined) {
  const expired = and(
    isNotNull(notes.deletedAt),
    sql`${notes.deletedAt} <= ${cutoff}`,
    workspaceIds ? inList(notes.workspaceId, workspaceIds) : undefined,
  )
  return db.transaction(async tx => {
    const [{ total }] = await tx.select({ total: count() }).from(notes).where(expired)
    if (!total) return 0
    const ids = tx.select({ id: notes.id }).from(notes).where(expired)
    await tx.delete(visits).where(and(eq(visits.resourceType, 'note'), inArray(visits.resourceId, ids)))
    await tx.delete(notes).where(expired)
    return total
  })
}

async function deleteExpiredFiles(cutoff: string, workspaceIds: Array<string> | undefined, renew: () => Promise<void>) {
  const deleted = await db
    .delete(files)
    .where(and(
      isNotNull(files.deletedAt),
      sql`${files.deletedAt} <= ${cutoff}`,
      workspaceIds ? inList(files.workspaceId, workspaceIds) : undefined,
    ))
    .returning({ storageKey: files.storageKey })

  const fileObjectsDeleted = await releaseFileObjects(deleted.map(row => row.storageKey), renew)

  return {
    fileObjectsDeleted,
    filesDeleted: deleted.length,
  }
}
