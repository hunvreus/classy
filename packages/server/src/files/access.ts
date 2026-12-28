import { and, eq, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { files } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { assertResourceWorkspace } from '@/server/workspace/metadata'
import { requireFolderAccess, requireWorkspaceMembership, type AccessLevel } from '@/server/workspace/permissions'

export type FileRow = typeof files.$inferSelect

export async function requireFileAccess(
  userId: string,
  { workspaceId, parentFolderId }: Pick<FileRow, 'workspaceId' | 'parentFolderId'>,
  level: AccessLevel,
  includeDeleted = false,
  reader: Pick<typeof db, 'select'> = db,
) {
  if (!parentFolderId) {
    const membership = await requireWorkspaceMembership(userId, workspaceId, reader)
    return { ...membership, accessLevel: 'full_access' as const }
  }
  const access = await requireFolderAccess(userId, parentFolderId, level, { includeDeleted, reader })
  assertResourceWorkspace(access.workspace.id, workspaceId, 'File not found')
  return access
}

export async function fileForUser(
  userId: string, workspaceId: string, fileId: string, level: AccessLevel, state?: 'ready',
) {
  const row = await db.query.files.findFirst({
    where: and(eq(files.workspaceId, workspaceId), eq(files.id, fileId), isNull(files.deletedAt)),
  })
  if (!row || (state && row.state !== state)) throw new ApiError(404, 'File not found')
  const access = await requireFileAccess(userId, row, level)
  return { row, access }
}

export async function trashFileForUser(
  userId: string, workspaceId: string, fileId: string, action: 'read' | 'restore' | 'purge',
) {
  const row = await db.query.files.findFirst({
    where: and(eq(files.workspaceId, workspaceId), eq(files.id, fileId)),
  })
  // Retrying a restore after a lost response returns the already restored file.
  if (!row || (!row.deletedAt && action !== 'restore')) throw new ApiError(404, 'File not found')
  const access = await requireFileAccess(userId, row, 'full_access', true)
  return { row, access }
}
