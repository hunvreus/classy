import { releaseFileObjects } from '@/server/files/objects'
import { withLock } from '@/db/operations'

import { and, eq, isNull, sql } from 'drizzle-orm'

import { db } from '@/db'
import { files, workspaces } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { avatarStorageKeyFromUrl } from '@/server/avatars/service'
import { pruneObjects } from '@/server/storage/cleanup'

type CleanupState = 'reserved' | 'uploading' | 'failed'

type StaleFileRow = {
  id: string
  state: CleanupState
  storageKey: string
  updatedAt: string
}

export type FileCleanupOptions = {
  failedOlderThanMs?: number
  orphanOlderThanMs?: number
  reservedOlderThanMs?: number
  uploadingOlderThanMs?: number
}

export type FileCleanupResult = {
  lockAcquired: boolean
  orphanFilesDeleted: number
  staleRowsDeleted: number
}

const DEFAULT_RESERVED_AGE_MS = 60 * 60 * 1000
const DEFAULT_UPLOADING_AGE_MS = 60 * 60 * 1000
const DEFAULT_FAILED_AGE_MS = 7 * 24 * 60 * 60 * 1000
const LOCK_NAME = 'classy.files.cleanup'

/**
 * Deletes stale transient upload rows and orphaned objects.
 * Side effects: deletes DB rows in `reserved`/`uploading`/`failed` states and deletes matching objects.
 */
export async function cleanupFiles(options: FileCleanupOptions = {}): Promise<FileCleanupResult> {
  return withLock<FileCleanupResult>(LOCK_NAME, {
    lockAcquired: false,
    orphanFilesDeleted: 0,
    staleRowsDeleted: 0,
  }, async renew => {
    const staleRowsDeleted = await deleteStaleFileRows(options, renew)
    const orphanFilesDeleted = await pruneObjects('uploads', loadKnownUploadObjectKeys, { ageMs: options.orphanOlderThanMs, renew })
    return {
      lockAcquired: true,
      orphanFilesDeleted,
      staleRowsDeleted,
    }
  })
}

async function deleteStaleFileRows(options: FileCleanupOptions, renew: () => Promise<void>) {
  const staleRows = await findStaleFileRows(options)
  let deleted = 0

  for (const row of staleRows) {
    await renew()
    const removed = await db
      .delete(files)
      .where(and(
        eq(files.id, row.id),
        eq(files.state, row.state),
        eq(files.updatedAt, row.updatedAt),
        isNull(files.deletedAt),
      ))
      .returning({ storageKey: files.storageKey })

    if (removed.length === 0) {
      continue
    }

    deleted += 1
    await releaseFileObjects([removed[0].storageKey])
  }

  return deleted
}

async function findStaleFileRows(options: FileCleanupOptions): Promise<Array<StaleFileRow>> {
  const now = Date.now()
  const reservedCutoff = new Date(now - (options.reservedOlderThanMs ?? DEFAULT_RESERVED_AGE_MS)).toISOString()
  const uploadingCutoff = new Date(now - (options.uploadingOlderThanMs ?? DEFAULT_UPLOADING_AGE_MS)).toISOString()
  const failedCutoff = new Date(now - (options.failedOlderThanMs ?? DEFAULT_FAILED_AGE_MS)).toISOString()

  const rows = await db
    .select({
      id: files.id,
      state: files.state,
      storageKey: files.storageKey,
      updatedAt: files.updatedAt,
    })
    .from(files)
    .where(sql`
      ${files.deletedAt} is null
      and (
        (${files.state} = 'reserved' and ${files.updatedAt} < ${reservedCutoff})
        or (${files.state} = 'uploading' and ${files.updatedAt} < ${uploadingCutoff})
        or (${files.state} = 'failed' and ${files.updatedAt} < ${failedCutoff})
      )
    `)

  return rows.filter((row): row is StaleFileRow => (
    row.state === 'reserved'
    || row.state === 'uploading'
    || row.state === 'failed'
  ))
}

async function loadKnownUploadObjectKeys() {
  const [fileRows, userRows, workspaceRows] = await Promise.all([
    db.select({ storageKey: files.storageKey }).from(files),
    db.select({ image: user.image }).from(user),
    db.select({ image: workspaces.image }).from(workspaces),
  ])
  const knownKeys = new Set(fileRows.map((row) => row.storageKey))

  for (const row of [...userRows, ...workspaceRows]) {
    const storageKey = avatarStorageKeyFromUrl(row.image)
    if (storageKey) {
      knownKeys.add(storageKey)
    }
  }

  return knownKeys
}
