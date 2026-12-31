import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { decodeLinkPath } from '@classy/contracts/link-target'
import { isBareWorkspaceHref, isExternalHref, workspaceHrefCandidates } from '@classy/contracts/workspace-links'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'

import { db } from '@/db'
import type { Transaction } from '@/db/operations'
import { files, type notes } from '@/db/app-schema'
import { sanitizeEntryName } from '@/lib/workspace/names'
import { agentActorRef, type ActorRef, actingUserRef as userActorRef } from '@/server/actors'
import {
  requireAgentEntryParentAccess, requireAgentFileAccess, requireAgentNoteAccess, type AgentContext,
} from '@/server/agents/service'
import { ApiError } from '@/server/api-error'
import { runUniqueMutation } from '@/server/db-errors'
import { notifyFileChange, removeEntryRefs } from '@/server/refs/indexing'
import { queueRename } from '@/server/refs/queue'
import { runPendingRename } from '@/server/refs/rename'
import { listResourceRefs, reconcileTargetRefs } from '@/server/refs/service'
import { readObject } from '@/server/storage/object-store'
import { requireEntryParent, restoreParent } from '@/server/workspace/entry'
import { assertResourceWorkspace, setResourceFavorite } from '@/server/workspace/metadata'
import { folderPath } from '@/server/workspace/path'
import { canManageWorkspace, requireNotePermission, requireWorkspaceRole } from '@/server/workspace/permissions'
import { createWorkspaceResolveGraph, resolveWorkspaceHref } from '@/server/workspace/resolve'
import { fileForUser, requireFileAccess, trashFileForUser, type FileRow } from './access'
import { allocateFilePath } from './names'
import { moveFileObject, newFileKey, releaseFileObjects, revisionPrefix } from './objects'
import { fileDtoForAgent, fileDtoForUser, fileMetadataForAgent, fileMetadataForUser } from './projection'
import { reserveFile, uploadFile, validateReplacementSize, type ReserveFileInput } from './uploads'

export async function reserveFileForNote(userId: string, input: ReserveFileInput) {
  const { note } = await requireNotePermission(userId, input.noteId, 'edit')
  const { row, href } = await reserveFile(userActorRef(userId), note, input, (parentFolderId, tx) =>
    requireFileAccess(userId, { workspaceId: note.workspaceId, parentFolderId }, 'edit', false, tx))
  return fileDtoForUser(userId, row, href)
}

export async function reserveFileForAgent(context: AgentContext, input: ReserveFileInput) {
  assertResourceWorkspace(input.workspaceId, context.agent.workspaceId, 'Note not found')
  const { note } = await requireAgentNoteAccess(context, input.noteId, 'edit')
  const { row, href } = await reserveFile(agentActorRef(context.agent.id), note, input, (parentFolderId, tx) =>
    requireAgentEntryParentAccess(context, tx, parentFolderId))
  return fileDtoForAgent(context, row, href)
}

export async function uploadReservedFile(userId: string, workspaceId: string, fileId: string, upload: File) {
  const { row } = await fileForUser(userId, workspaceId, fileId, 'edit')
  const ready = await uploadFile(row, upload, (parentFolderId, tx) =>
    requireFileAccess(userId, { workspaceId, parentFolderId }, 'edit', false, tx))
  return fileDtoForUser(userId, ready)
}

export async function uploadReservedFileForAgent(context: AgentContext, workspaceId: string, fileId: string, upload: File) {
  const { file } = await requireAgentFileAccess(context, workspaceId, fileId, 'edit')
  const ready = await uploadFile(file, upload, (parentFolderId, tx) =>
    requireAgentEntryParentAccess(context, tx, parentFolderId))
  return fileDtoForAgent(context, ready)
}

export async function validateReplacement(userId: string, workspaceId: string, fileId: string, size: number) {
  const { row } = await fileForUser(userId, workspaceId, fileId, 'edit')
  await validateReplacementSize(row, size)
  return row
}

export async function resolveFileHrefForNote(userId: string, workspaceId: string, noteId: string, href: string) {
  const { note } = await requireNotePermission(userId, noteId, 'view')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
  const { resolved, row } = await resolveFile(note, href)

  const access = await requireFileAccess(userId, row, 'view')
  const dto = await fileDtoForUser(userId, row, href, access)
  return {
    ...dto,
    renderUrl: `/api/workspaces/${workspaceId}/files/${row.id}/content`,
    resolvedPath: access.role ? resolved.resolvedPath : dto.path,
  }
}

async function resolveFile(note: Pick<typeof notes.$inferSelect, 'workspaceId' | 'parentFolderId'>, href: string) {
  const { workspaceId } = note
  if (isExternalHref(href)) throw new ApiError(404, 'File not found')
  const sourcePath = await folderPath(workspaceId, note.parentFolderId)
  const active = and(eq(files.workspaceId, workspaceId), isNull(files.deletedAt))
  const paths = workspaceHrefCandidates(sourcePath, href).map(path => path.toLowerCase())
  if (!paths.length) throw new ApiError(404, 'File not found')
  // Probe the active path index first. Bare aliases fall back to a basename
  // anywhere in the workspace. Keep Unicode matching in the shared resolver.
  const ascii = paths.every(path => /^[ -~]+$/.test(path))
  const alias = decodeLinkPath(href)
  const direct = ascii ? await db.query.files.findMany({
    where: and(active, inArray(sql`lower(${files.path})`, paths)),
  }) : []
  let candidates: Pick<FileRow, 'id' | 'path'>[] = direct
  if (!direct.length && (!ascii || isBareWorkspaceHref(alias))) {
    candidates = await db.query.files.findMany({
      columns: { id: true, path: true },
      where: and(active, ascii ? eq(sql`lower(${files.name})`, alias.toLowerCase()) : undefined),
    })
  }
  const graph = createWorkspaceResolveGraph({ files: candidates, folders: [], notes: [] })
  const resolved = resolveWorkspaceHref(sourcePath, href, graph)
  const match = candidates.find(file => file.id === resolved.targetId)
  if (!match || !resolved.resolvedPath) throw new ApiError(404, 'File not found')
  const row = direct.find(file => file.id === match.id) ?? await db.query.files.findFirst({
    where: and(active, eq(files.id, match.id), eq(files.path, match.path)),
  })

  if (!row || row.state !== 'ready') {
    throw new ApiError(404, 'File not found')
  }

  return { resolved, row }
}

export async function resolveFileHrefForAgent(
  context: AgentContext,
  workspaceId: string,
  noteId: string,
  href: string,
) {
  const { note } = await requireAgentNoteAccess(context, noteId, 'view')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
  const { row } = await resolveFile(note, href)
  await requireAgentFileAccess(context, workspaceId, row.id, 'view')
  const dto = await fileDtoForAgent(context, row, href)
  return {
    ...dto,
    renderUrl: `/api/workspaces/${workspaceId}/files/${row.id}/content`,
    resolvedPath: dto.path,
  }
}

export async function listFileRefsForUser(userId: string, workspaceId: string, fileId: string) {
  const { access } = await fileForUser(userId, workspaceId, fileId, 'view', 'ready')
  return listResourceRefs(userId, access.workspace, Boolean(access.role), 'file', fileId)
}

export async function getTrashedFileForUser(userId: string, workspaceId: string, fileId: string) {
  const { row, access } = await trashFileForUser(userId, workspaceId, fileId, 'read')
  return fileMetadataForUser(userId, row, access)
}

export async function readFileContentForUser(
  userId: string, workspaceId: string, fileId: string, trash = false, ifNoneMatch?: string | null,
) {
  const { row } = trash
    ? await trashFileForUser(userId, workspaceId, fileId, 'read')
    : await fileForUser(userId, workspaceId, fileId, 'view', 'ready')
  // Replacement allocates an immutable object key. Legacy paths can be
  // reused, so never validate them without reading the object.
  if (trash || row.kind !== 'image' || !row.storageKey.startsWith(revisionPrefix(workspaceId, fileId))) {
    return fileContent(row)
  }
  const revision = JSON.stringify([userId, row.storageKey, row.name, row.mimeType, row.updatedAt])
  const etag = '"' + createHash('sha256').update(revision).digest('base64url') + '"'
  const unchanged = ifNoneMatch?.split(',').some(value => {
    const tag = value.trim()
    return tag === '*' || tag === etag || tag === 'W/' + etag
  })
  if (unchanged) return { contentType: row.mimeType, fileName: row.name, etag, stream: null }
  return { ...await fileContent(row), etag }
}

export async function readFileContentForAgent(context: AgentContext, workspaceId: string, fileId: string) {
  const { file } = await requireAgentFileAccess(context, workspaceId, fileId, 'view')
  if (file.state !== 'ready') throw new ApiError(404, 'File not found')
  return fileContent(file)
}

async function fileContent(row: FileRow) {
  return {
    contentType: row.mimeType,
    fileName: row.name,
    stream: Readable.toWeb(await readObject('uploads', row.storageKey)) as ReadableStream<Uint8Array>,
  }
}

export async function updateFileFavoriteForUser(
  userId: string,
  fileId: string,
  favorite: boolean,
  workspaceId: string,
) {
  const { row, access } = await fileForUser(userId, workspaceId, fileId, 'view')
  await setResourceFavorite(userId, row.workspaceId, 'file', row.id, favorite)
  return fileMetadataForUser(userId, row, access)
}

export async function renameFileForUser(userId: string, fileId: string, basename: string, workspaceId: string) {
  const { row } = await fileForUser(userId, workspaceId, fileId, 'edit')
  const result = await renameFileRow(userActorRef(userId), row, basename, tx => requireFileAccess(userId, row, 'edit', false, tx))
  return fileMetadataForUser(userId, result)
}

type CheckAccess = (tx: Transaction) => Promise<unknown>

async function renameFileRow(actor: ActorRef, row: FileRow, basename: string, check: CheckAccess) {
  const extension = extname(row.name)
  const nextBase = sanitizeEntryName(basename, 'Untitled')
  return updateFilePath(actor, row, {
    name: `${nextBase}${extension}`,
    parentFolderId: row.parentFolderId,
  }, check)
}

export async function renameFileForAgent(context: AgentContext, fileId: string, basename: string, workspaceId: string) {
  const { file } = await requireAgentFileAccess(context, workspaceId, fileId, 'edit')
  const result = await renameFileRow(agentActorRef(context.agent.id), file, basename,
    tx => requireAgentEntryParentAccess(context, tx, file.parentFolderId))
  return fileMetadataForAgent(context, result)
}

export async function moveFileForUser(userId: string, fileId: string, parentFolderId: string | null, workspaceId: string) {
  const { row } = await fileForUser(userId, workspaceId, fileId, 'full_access')
  const result = await updateFilePath(userActorRef(userId), row, { name: row.name, parentFolderId }, async tx => {
    await requireFileAccess(userId, row, 'full_access', false, tx)
    await requireEntryParent(tx, userId, workspaceId, parentFolderId, true)
  })
  return fileMetadataForUser(userId, result)
}

export async function moveFileForAgent(
  context: AgentContext,
  fileId: string,
  parentFolderId: string | null,
  workspaceId: string,
) {
  const { file } = await requireAgentFileAccess(context, workspaceId, fileId, 'edit')
  const result = await updateFilePath(agentActorRef(context.agent.id), file, { name: file.name, parentFolderId },
    tx => requireAgentEntryParentAccess(context, tx, parentFolderId, file.parentFolderId))
  return fileMetadataForAgent(context, result)
}

export async function deleteFileForUser(userId: string, workspaceId: string, fileId: string) {
  const { row } = await fileForUser(userId, workspaceId, fileId, 'full_access')
  const now = new Date().toISOString()

  const publish = await db.transaction(async tx => {
    await requireCurrentFile(tx, row)
    await requireFileAccess(userId, row, 'full_access', false, tx)
    const notify = await removeEntryRefs(tx, workspaceId, { fileIds: [fileId] })
    await tx.update(files).set({
      state: row.state === 'ready' ? 'deleted' : row.state === 'uploading' ? 'failed' : row.state,
      deletedAt: now,
      updatedAt: now,
    }).where(eq(files.id, row.id))
    return notify
  })
  publish()
}

export async function restoreFileForUser(userId: string, workspaceId: string, fileId: string) {
  const { row, access } = await trashFileForUser(userId, workspaceId, fileId, 'restore')
  if (!row.deletedAt) return fileMetadataForUser(userId, row, access)
  const next = await relocateFile(row, { restoreBy: userId }, tx => requireFileAccess(userId, row, 'full_access', true, tx))
  if (next.state === 'ready') {
    await reconcileTargetRefs({ actor: userActorRef(userId), workspaceId, aliases: [next.name] })
    await notifyFileChange(workspaceId, fileId)
  }
  return fileMetadataForUser(userId, next)
}

export async function permanentlyDeleteFileForUser(userId: string, workspaceId: string, fileId: string) {
  const { row, access } = await trashFileForUser(userId, workspaceId, fileId, 'purge')
  if (!row.deletedAt) throw new ApiError(404, 'File not found')
  if (!access.role || !canManageWorkspace(access.role)) {
    throw new ApiError(403, 'Forbidden')
  }
  await db.transaction(async tx => {
    await requireCurrentFile(tx, row)
    await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin'], tx)
    await tx.delete(files).where(eq(files.id, row.id))
  })
  await releaseFileObjects([row.storageKey])
}

async function updateFilePath(
  actor: ActorRef,
  row: FileRow,
  input: Pick<FileRow, 'name' | 'parentFolderId'>,
  check: CheckAccess,
): Promise<FileRow> {
  if (row.state === 'uploading') throw new ApiError(409, 'File upload in progress')
  const next = await relocateFile(row, { ...input, actor }, check)
  await runPendingRename('file', row.id)
  return next
}

async function requireCurrentFile(tx: Pick<typeof db, 'query'>, row: FileRow) {
  const { id } = row
  const current = await tx.query.files.findFirst({
    where: and(
      eq(files.id, id), eq(files.workspaceId, row.workspaceId), eq(files.storageKey, row.storageKey),
      row.parentFolderId ? eq(files.parentFolderId, row.parentFolderId) : isNull(files.parentFolderId),
      eq(files.name, row.name), eq(files.updatedAt, row.updatedAt),
      eq(files.state, row.state), row.deletedAt ? eq(files.deletedAt, row.deletedAt) : isNull(files.deletedAt),
    ),
    columns: { id: true },
  })
  if (!current) throw new ApiError(409, 'File changed. Refresh and try again.')
}

type FileDestination = (Pick<FileRow, 'name' | 'parentFolderId'> & { actor: ActorRef }) | { restoreBy: string }

async function relocateFile(row: FileRow, destination: FileDestination, check: CheckAccess) {
  const { id, workspaceId } = row
  const hasBytes = row.state === 'ready' || row.state === 'deleted'
  const storageKey = hasBytes && !row.storageKey.startsWith(revisionPrefix(workspaceId, id))
    ? newFileKey(workspaceId, id)
    : row.storageKey
  return moveFileObject(row.storageKey, storageKey, () => runUniqueMutation(() => db.transaction(async tx => {
    await requireCurrentFile(tx, row)
    await check(tx)
    const parentFolderId = 'restoreBy' in destination
      ? await restoreParent(tx, destination.restoreBy, 'file', row)
      : destination.parentFolderId
    const requested = 'restoreBy' in destination ? row.name : destination.name
    const changes = {
      parentFolderId,
      ...await allocateFilePath(tx, workspaceId, parentFolderId, requested, id),
      storageKey,
      state: row.state === 'deleted' ? 'ready' : row.state,
      deletedAt: null,
      updatedAt: new Date().toISOString(),
    }
    await tx.update(files).set(changes).where(eq(files.id, id))
    if ('actor' in destination && changes.path !== row.path) {
      await queueRename(tx, { workspaceId, fileId: id, name: changes.name, actor: destination.actor })
    }
    return { ...row, ...changes }
  }), 'Unable to allocate file name'))
}
