import { posix } from 'node:path'
import { and, eq, isNull, sql } from 'drizzle-orm'

import { db } from '@/db'
import type { Transaction } from '@/db/operations'
import { files, folders, notes, workspaces } from '@/db/app-schema'
import { defaultAllowedFileCategories } from '@/lib/workspace/file-types'
import { sanitizeEntryName } from '@/lib/workspace/names'
import type { ActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { runUniqueMutation } from '@/server/db-errors'
import { deployment } from '@/server/deployment'
import { notifyFileChange } from '@/server/refs/indexing'
import { reconcileTargetRefs } from '@/server/refs/service'
import { writeObject } from '@/server/storage/object-store'
import { assertResourceWorkspace } from '@/server/workspace/metadata'
import { activeSiblings } from '@/server/workspace/names'
import { folderPath } from '@/server/workspace/path'
import type { FileRow } from './access'
import { allocateFilePath } from './names'
import { newFileKey, releaseFileObjects } from './objects'
import { assertFileBytes, normalizeFileName, validateFile } from './validation'

export type ReserveFileInput = {
  contentType?: string | null
  fileName: string
  noteId: string
  size: number
  workspaceId: string
}

async function loadWorkspaceFileConfig(workspaceId: string, reader: Pick<typeof db, 'query'> = db) {
  const workspace = await reader.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { config: true },
  })
  return {
    allowed: {
      ...defaultAllowedFileCategories,
      ...workspace?.config.files?.allowed,
    },
    base: workspace?.config.files?.base ?? 'note-folder',
    path: workspace?.config.files?.path ?? null,
  }
}

type DestinationCheck = (folderId: string | null, tx: Transaction) => Promise<unknown>

async function ensureFolderPath(workspaceId: string, parentFolderId: string | null, path: string, check: DestinationCheck) {
  const segments = path
    .split('/')
    .map((segment) => sanitizeEntryName(segment, ''))
    .filter(Boolean)

  let cursor = parentFolderId
  for (const segment of segments) {
    // D1 stages writes until commit. Resolve each segment against a
    // committed parent so competing uploads can share the same folder.
    const parent: string | null = cursor
    cursor = await db.transaction(async tx => {
      await check(parent, tx)
      const siblingNote = await tx.query.notes.findFirst({
        where: and(activeSiblings(notes, { workspaceId, parentFolderId: parent }), sql`lower(${notes.name}) = lower(${segment})`),
        columns: { id: true },
      })
      if (siblingNote) {
        throw new ApiError(409, 'File folder conflicts with an existing note')
      }

      const existing = await tx.query.folders.findFirst({
        where: and(activeSiblings(folders, { workspaceId, parentFolderId: parent }), sql`lower(${folders.name}) = lower(${segment})`),
        columns: { id: true },
      })
      if (existing) return existing.id

      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      await tx.insert(folders).values({
        id, workspaceId, name: segment, parentFolderId: parent, createdAt: now, updatedAt: now,
      })
      return id
    })
  }
  return cursor
}

export async function reserveFile(
  actor: ActorRef,
  note: Pick<typeof notes.$inferSelect, 'workspaceId' | 'parentFolderId'>,
  input: ReserveFileInput,
  requireDestination: DestinationCheck,
) {
  const { workspaceId } = note
  assertResourceWorkspace(workspaceId, input.workspaceId, 'Note not found')
  const normalized = normalizeFileName(input.fileName)
  const config = await loadWorkspaceFileConfig(workspaceId)
  const type = validateFile(normalized, input.size, config.allowed, input.contentType)

  // Check access before creating configured subfolders and again at the destination.
  const base = config.base === 'workspace-root' ? null : note.parentFolderId
  const parentFolderId = config.path ? await ensureFolderPath(workspaceId, base, config.path, requireDestination) : base

  const now = new Date().toISOString()
  const id = crypto.randomUUID()
  const row = await runUniqueMutation(() => db.transaction(async tx => {
    await requireDestination(parentFolderId, tx)
    const { name, path } = await allocateFilePath(tx, workspaceId, parentFolderId, normalized)
    const row: FileRow = {
      id,
      workspaceId,
      parentFolderId,
      name,
      path,
      kind: type.kind,
      mimeType: type.mimeType,
      size: input.size,
      storageKey: newFileKey(workspaceId, id),
      state: 'reserved',
      createdByUserId: actor.kind === 'user' ? actor.userId : null,
      createdByAgentId: actor.kind === 'agent' ? actor.agentId : null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }
    await deployment.checkCapacity?.(tx, workspaceId, { type: 'file', size: row.size })
    await tx.insert(files).values(row)
    return row
  }), 'Unable to allocate file name')
  await reconcileTargetRefs({ actor, workspaceId, aliases: [row.name] })
  const source = await folderPath(workspaceId, note.parentFolderId)
  return { row, href: posix.relative(source || '.', row.path) || row.name }
}

export async function validateReplacementSize(row: FileRow, size: number) {
  if (row.state !== 'ready') throw new ApiError(409, 'File is not ready')
  const config = await loadWorkspaceFileConfig(row.workspaceId)
  validateFile(row.name, size, config.allowed, row.mimeType)
  await deployment.checkCapacity?.(db, row.workspaceId, { type: 'file', size, replace: row.id })
}

export async function uploadFile(row: FileRow, upload: File, requireDestination: DestinationCheck) {
  if (row.state !== 'reserved' && row.state !== 'failed') {
    throw new ApiError(409, 'File cannot be uploaded in its current state')
  }

  const storageKey = newFileKey(row.workspaceId, row.id)
  const active = and(eq(files.id, row.id), isNull(files.deletedAt))
  const reservation = and(active, eq(files.state, row.state), eq(files.updatedAt, row.updatedAt))
  const uploading = and(active, eq(files.state, 'uploading'), eq(files.storageKey, storageKey))
  const bytes = Buffer.from(await upload.arrayBuffer())
  assertFileBytes(bytes, row.mimeType)
  const size = bytes.byteLength
  const type = await db.transaction(async tx => {
    const [current] = await tx.select({ parent: files.parentFolderId }).from(files).where(reservation)
    if (!current) throw new ApiError(409, 'File reservation changed')
    await requireDestination(current.parent, tx)
    const config = await loadWorkspaceFileConfig(row.workspaceId, tx)
    const type = validateFile(row.name, size, config.allowed, row.mimeType)
    await deployment.checkCapacity?.(tx, row.workspaceId, { type: 'file', size, replace: row.id })
    await tx.update(files)
      .set({ state: 'uploading', storageKey, size, updatedAt: new Date().toISOString() })
      .where(reservation)
    return type
  })

  let ready: FileRow
  try {
    await writeObject('uploads', storageKey, bytes)
    // The destination and its grants may have changed during the transfer.
    ready = await db.transaction(async tx => {
      const current = await tx.query.files.findFirst({ where: uploading })
      if (!current) throw new ApiError(409, 'File changed during upload')
      await requireDestination(current.parentFolderId, tx)
      const changes = { mimeType: type.mimeType, size, state: 'ready' as const, updatedAt: new Date().toISOString() }
      await tx.update(files).set(changes).where(uploading)
      return { ...current, ...changes }
    })
  } catch (error) {
    // Never change a newer attempt. On an ambiguous commit, keep any bytes
    // that are still referenced by the published file.
    await db.update(files)
      .set({ state: 'failed', storageKey: row.storageKey, updatedAt: new Date().toISOString() })
      .where(uploading)
    await releaseFileObjects([storageKey]).catch(() => {})
    throw error
  }

  await notifyFileChange(row.workspaceId, row.id)
  return ready
}
