import { archiveLinks } from './links'
import { archivePaths, folderPathResolver, safePathSegment } from './paths'
import { folderTree } from '@/server/workspace/folder-tree'
import { inList } from '@/db/lists'
import { assertUserActive } from '@/server/admin/service'
import { contentDisposition } from '@/server/files/disposition'
import { createWriteStream } from 'node:fs'
import { mkdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { finished, pipeline } from 'node:stream/promises'
import { dirname, join } from 'node:path'

import { render } from '@react-email/render'
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { ZipFile } from 'yazl'

import { db } from '@/db'
import { exportArtifacts, files, folders, jobs, members, notes, notifications, type ExportOptions, workspaces } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { renderNoteHtml } from '@/server/export-html'
import { ApiError } from '@/server/api-error'
import { readActiveCollabDocContent } from '@/server/collab/invalidation'
import { deliveryJob } from '@/server/notifications/queue'
import { shouldAppNotification, shouldEmailNotification } from '@/server/notifications/service'
import { checkLease, createQueuedJobRow, leasedWrite, type JobLease } from '@/server/jobs/service'
import { sendEmail } from '@/server/email/service'
import { buildAppUrl } from '@/server/invites/email'
import { publishUserEvent } from '@/server/user/events'
import { canManageWorkspace, requireFolderAccess, requireNoteAccess, requireWorkspaceMembership } from '@/server/workspace/permissions'
import { pruneObjects } from '@/server/storage/cleanup'
import { deleteObject, readObject, writeObjectFromFile } from '@/server/storage/object-store'

export type ExportScope = 'workspace' | 'folder' | 'note'
export type ExportFormat = 'markdown' | 'html'

type CreateExportInput = {
  format?: ExportFormat
  includeFiles?: boolean
  resourceId?: string | null
  scope: ExportScope
  workspaceId: string
}

type ExportJobPayload = {
  exportId: string
}

const EXPORT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Creates a workspace-scoped export artifact and queues ZIP generation.
 * Side effects: inserts one export row, inserts one job row, and emits a user event.
 */
export async function createExportForUser(userId: string, input: CreateExportInput) {
  const membership = await requireWorkspaceMembership(userId, input.workspaceId)
  const scope = normalizeScope(input.scope)
  const format = normalizeFormat(input.format ?? 'markdown')
  const includeFiles = input.includeFiles ?? true

  if (scope === 'workspace' && !canManageWorkspace(membership.role)) {
    throw new ApiError(403, 'Forbidden')
  }

  let resourceId: string | null = null
  let name = membership.workspace.name
  if (scope === 'folder') {
    if (!input.resourceId) {
      throw new ApiError(400, 'Folder is required')
    }
    const { folder } = await requireFolderAccess(userId, input.resourceId, 'view')
    if (folder.workspaceId !== input.workspaceId) {
      throw new ApiError(404, 'Folder not found')
    }
    resourceId = folder.id
    name = folder.name
  }
  if (scope === 'note') {
    if (!input.resourceId) {
      throw new ApiError(400, 'Note is required')
    }
    const { note } = await requireNoteAccess(userId, input.resourceId, 'view')
    if (note.workspaceId !== input.workspaceId) {
      throw new ApiError(404, 'Note not found')
    }
    resourceId = note.id
    name = note.name
  }

  const now = new Date().toISOString()
  const exportRow = {
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    createdByUserId: userId,
    jobId: null,
    scope,
    resourceType: scope === 'workspace' ? null : scope,
    resourceId,
    name,
    format,
    status: 'queued',
    options: { includeFiles } satisfies ExportOptions,
    storageKey: null,
    size: null,
    error: null,
    expiresAt: new Date(Date.now() + EXPORT_EXPIRY_MS).toISOString(),
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  } satisfies typeof exportArtifacts.$inferInsert

  const job = createQueuedJobRow({
    queue: 'exports',
    type: 'export.create',
    payload: { exportId: exportRow.id },
    maxAttempts: 2,
  })

  const queuedExport = { ...exportRow, jobId: job.id }
  await db.transaction(async (tx) => {
    await tx.insert(jobs).values(job)
    await tx.insert(exportArtifacts).values(queuedExport)
  })
  publishUserEvent({ type: 'exports.invalidate', userId, workspaceId: input.workspaceId })
  return queuedExport
}

/**
 * Lists exports visible to a user in a workspace.
 * Side effects: none.
 */
export async function listWorkspaceExportsForUser(userId: string, workspaceId: string) {
  const membership = await requireWorkspaceMembership(userId, workspaceId)
  const rows = await db.query.exportArtifacts.findMany({
    where: canManageWorkspace(membership.role)
      ? eq(exportArtifacts.workspaceId, workspaceId)
      : and(eq(exportArtifacts.workspaceId, workspaceId), eq(exportArtifacts.createdByUserId, userId)),
    orderBy: (table, { desc }) => [desc(table.createdAt)],
    limit: 100,
  })

  return rows.map(exportRowWithCurrentStatus)
}

/**
 * Lists current exports requested by the user across workspaces they still belong to.
 * Side effects: none.
 */
export async function listExportsForUser(userId: string) {
  const rows = await db
    .select({
      export: exportArtifacts,
      member: {
        role: members.role,
      },
      workspace: {
        id: workspaces.id,
        name: workspaces.name,
        handle: workspaces.handle,
        image: workspaces.image,
      },
    })
    .from(exportArtifacts)
    .innerJoin(workspaces, eq(workspaces.id, exportArtifacts.workspaceId))
    .leftJoin(members, and(eq(members.workspaceId, exportArtifacts.workspaceId), eq(members.userId, userId)))
    .where(eq(exportArtifacts.createdByUserId, userId))
    .orderBy(desc(exportArtifacts.createdAt))
    .limit(100)

  const folderIds = rows
    .map((row) => row.member && row.export.scope === 'folder' ? row.export.resourceId : null)
    .filter((id): id is string => Boolean(id))
  const noteIds = rows
    .map((row) => row.member && row.export.scope === 'note' ? row.export.resourceId : null)
    .filter((id): id is string => Boolean(id))
  const folderRows = folderIds.length
    ? await db.query.folders.findMany({
        where: inList(folders.id, folderIds),
      })
    : []
  const noteRows = noteIds.length
    ? await db.query.notes.findMany({
        where: inList(notes.id, noteIds),
      })
    : []
  const folderPathsByWorkspace = new Map<string, ReturnType<typeof folderPathResolver>>()
  for (const row of [...folderRows, ...noteRows]) {
    if (!folderPathsByWorkspace.has(row.workspaceId)) {
      const workspaceFolders = await db.query.folders.findMany({
        where: and(eq(folders.workspaceId, row.workspaceId), isNull(folders.deletedAt)),
      })
      folderPathsByWorkspace.set(row.workspaceId, folderPathResolver(workspaceFolders))
    }
  }

  return rows.map((row) => {
    const folder = row.export.scope === 'folder' && row.export.resourceId
      ? folderRows.find((item) => item.id === row.export.resourceId)
      : null
    const note = row.export.scope === 'note' && row.export.resourceId
      ? noteRows.find((item) => item.id === row.export.resourceId)
      : null
    const parent = row.member ? folder ?? note : null
    const parentPath = parent
      ? folderPathsByWorkspace.get(parent.workspaceId)?.(parent.parentFolderId) || null
      : null
    return {
      export: exportRowWithCurrentStatus(row.export),
      resource: { parentPath },
      workspace: {
        ...row.workspace,
        accessible: Boolean(row.member),
      },
    }
  })
}

/**
 * Reads an export artifact after creator/admin authorization.
 * Side effects: opens an export object stream.
 */
export async function readExportContentForUser(userId: string, workspaceId: string, exportId: string) {
  const row = await getAuthorizedExport(userId, workspaceId, exportId)
  if (row.status !== 'done' || isExportPastExpiry(row) || !row.storageKey) {
    throw new ApiError(404, 'Export not ready')
  }

  const fileName = exportFileName(row.name, row.format)
  const contentType = 'application/zip'
  return {
    contentType,
    fileName,
    stream: await readObject('exports', row.storageKey),
  }
}

export function exportContentDisposition(fileName: string) {
  return contentDisposition(fileName, 'application/zip')
}

function exportRowWithCurrentStatus<T extends typeof exportArtifacts.$inferSelect>(row: T): T {
  if (row.status === 'done' && isExportPastExpiry(row)) {
    return { ...row, status: 'expired' }
  }

  return row
}

function isExportPastExpiry(row: Pick<typeof exportArtifacts.$inferSelect, 'expiresAt'>) {
  return Boolean(row.expiresAt && Date.parse(row.expiresAt) <= Date.now())
}

/**
 * Generates one export artifact for a claimed job.
 * Side effects: writes ZIP bytes, updates export/job metadata, creates notifications, and may send email.
 */
export async function performExportJob(
  payload: ExportJobPayload,
  options?: { finalAttempt?: boolean; job?: JobLease },
) {
  const job = options?.job
  const row = await db.query.exportArtifacts.findFirst({
    where: eq(exportArtifacts.id, payload.exportId),
  })

  if (!row || row.status === 'done' || row.status === 'expired' || row.status === 'canceled') {
    return
  }

  await leasedWrite(job, async (tx) => {
    await tx
      .update(exportArtifacts)
      .set({ status: 'running', updatedAt: new Date().toISOString() })
      .where(eq(exportArtifacts.id, row.id))
  })

  try {
    await assertUserActive(row.createdByUserId)
    await getAuthorizedExport(row.createdByUserId, row.workspaceId, row.id)
    const result = await writeExportZip(job, row)
    const now = new Date().toISOString()
    const notification = await buildExportNotification(row.createdByUserId, row.workspaceId, row.id, row.name)
    await leasedWrite(job, async (tx) => {
      await tx
        .update(exportArtifacts)
        .set({
          status: 'done',
          storageKey: result.storageKey,
          size: result.size,
          error: null,
          updatedAt: now,
          finishedAt: now,
        })
        .where(eq(exportArtifacts.id, row.id))

      await tx.insert(jobs).values(deliveryJob({ kind: 'export', exportId: row.id }))
      if (notification) {
        await tx.insert(notifications).values(notification)
      }
    })

    if (notification) {
      publishUserEvent({ type: 'notifications.invalidate', userId: row.createdByUserId })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const now = new Date().toISOString()
    await leasedWrite(job, async (tx) => {
      await tx
        .update(exportArtifacts)
        .set({
          status: options?.finalAttempt ? 'failed' : 'queued',
          error: message.slice(0, 1000),
          updatedAt: now,
          finishedAt: options?.finalAttempt ? now : null,
        })
        .where(eq(exportArtifacts.id, row.id))
    })
    throw error
  } finally {
    publishUserEvent({
      type: 'exports.invalidate',
      userId: row.createdByUserId,
      workspaceId: row.workspaceId,
    })
  }
}

/**
 * Expires completed exports whose retention has elapsed.
 * Side effects: deletes ZIP objects and updates export rows.
 */
export async function cleanupExpiredExports(now = new Date().toISOString(), job?: JobLease) {
  const rows = await db.query.exportArtifacts.findMany({
    where: and(
      eq(exportArtifacts.status, 'done'),
      isNotNull(exportArtifacts.expiresAt),
      sql`${exportArtifacts.expiresAt} < ${now}`,
    ),
  })

  for (const row of rows) {
    if (row.storageKey) {
      await checkLease(job)
      await deleteObject('exports', row.storageKey)
    }
    await leasedWrite(job, async (tx) => {
      await tx
        .update(exportArtifacts)
        .set({ status: 'expired', updatedAt: new Date().toISOString() })
        .where(eq(exportArtifacts.id, row.id))
    })
    publishUserEvent({
      type: 'exports.invalidate',
      userId: row.createdByUserId,
      workspaceId: row.workspaceId,
    })
  }

  const orphanObjectsDeleted = await pruneObjects('exports', async () => {
    const keys = await db.select({ key: exportArtifacts.storageKey }).from(exportArtifacts)
      .where(and(isNotNull(exportArtifacts.storageKey), eq(exportArtifacts.status, 'done')))
    return new Set(keys.map(row => row.key))
  }, { now, renew: () => checkLease(job) })
  return { expired: rows.length, orphanObjectsDeleted }
}

function normalizeScope(value: string): ExportScope {
  if (value === 'workspace' || value === 'folder' || value === 'note') {
    return value
  }
  throw new ApiError(400, 'Invalid export scope')
}

function normalizeFormat(value: string): ExportFormat {
  if (value === 'markdown' || value === 'html') {
    return value
  }
  throw new ApiError(400, 'Invalid export format')
}

async function getAuthorizedExport(userId: string, workspaceId: string, exportId: string) {
  const [row, membership] = await Promise.all([
    db.query.exportArtifacts.findFirst({
      where: and(eq(exportArtifacts.id, exportId), eq(exportArtifacts.workspaceId, workspaceId)),
    }),
    requireWorkspaceMembership(userId, workspaceId),
  ])

  if (!row) {
    throw new ApiError(404, 'Export not found')
  }

  if ((row.createdByUserId !== userId || row.scope === 'workspace') && !canManageWorkspace(membership.role)) {
    throw new ApiError(404, 'Export not found')
  }

  return row
}

async function writeExportZip(job: JobLease | undefined, row: typeof exportArtifacts.$inferSelect) {
  const format = normalizeFormat(row.format)
  const snapshot = await loadExportSnapshot(row, format)
  const links = archiveLinks(snapshot.files)
  const storageKey = `${row.workspaceId}/${row.id}/${crypto.randomUUID()}/${safePathSegment(exportFileName(row.name, row.format))}`
  const target = join(tmpdir(), 'classy-exports', crypto.randomUUID() + '.zip')
  await mkdir(dirname(target), { recursive: true })

  const zip = new ZipFile()
  const output = createWriteStream(target)
  zip.on('error', (error: Error) => output.destroy(error))
  const done = pipeline(zip.outputStream, output, { signal: job?.signal })
  // The disk can fail while a note or attachment is still being fetched.
  void done.catch(() => {})

  try {
    for (const note of snapshot.notes) {
      job?.signal?.throwIfAborted()
      const content = links.rewrite(note, await latestNoteContent(note))
      const output = format === 'html' ? renderNoteHtml(note.name, content) : content
      zip.addBuffer(Buffer.from(output), note.path, {
        mtime: new Date(note.updatedAt),
      })
    }

    const missing: string[] = []
    for (const file of snapshot.files) {
      if (row.scope === 'note' && !links.referenced.has(file.id)) continue
      job?.signal?.throwIfAborted()
      const stream = await readObject('uploads', file.storageKey).catch(error => {
        if (error instanceof ApiError && error.status === 404) return null
        throw error
      })
      if (!stream) {
        missing.push(file.path)
        continue
      }
      try {
        // yazl queues streams but doesn't observe input errors. Drain this
        // file before opening another, stopping if the ZIP destination fails.
        zip.addReadStream(stream, file.path, { mtime: new Date(file.updatedAt) })
        await Promise.race([finished(stream, { cleanup: true }), done])
      } finally {
        stream.destroy()
      }
    }

    if (missing.length) {
      const report = ['These files were unavailable during export.', '', ...missing, ''].join('\n')
      zip.addBuffer(Buffer.from(report), snapshot.warningPath)
    }
    zip.end()
    await done
    const fileStat = await stat(target)
    await checkLease(job)
    await writeObjectFromFile('exports', storageKey, target)
    return { storageKey, size: fileStat.size }
  } finally {
    output.destroy()
    await done.catch(() => {})
    await unlink(target).catch(() => {})
  }
}

async function loadExportSnapshot(row: typeof exportArtifacts.$inferSelect, format: ExportFormat) {
  const { workspaceId, resourceId, scope } = row
  if (scope !== 'workspace' && !resourceId) throw new Error('Invalid export scope')
  const root = scope === 'folder' && resourceId ? resourceId : undefined
  const subtree = root ? sql`(${folderTree(workspaceId, root)} select id from folder_tree)` : undefined

  const [workspaceFolders, selectedNotes, selectedFiles] = await Promise.all([
    db.query.folders.findMany({
      columns: { id: true, name: true, parentFolderId: true },
      where: and(eq(folders.workspaceId, workspaceId), isNull(folders.deletedAt)),
    }),
    db.query.notes.findMany({
      where: and(
        eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt),
        scope === 'note' && resourceId ? eq(notes.id, resourceId) : undefined,
        subtree && sql`${notes.parentFolderId} in ${subtree}`,
      ),
    }),
    row.options.includeFiles === false ? [] : db.query.files.findMany({
      where: and(
        eq(files.workspaceId, workspaceId), eq(files.state, 'ready'), isNull(files.deletedAt),
        subtree && sql`${files.parentFolderId} in ${subtree}`,
      ),
    }),
  ])

  const paths = archivePaths(workspaceFolders, root)
  const workspacePath = folderPathResolver(workspaceFolders)
  const extension = format === 'html' ? '.html' : '.md'
  return {
    notes: selectedNotes.map(note => ({
      ...note,
      path: paths(scope === 'note' ? null : note.parentFolderId, safePathSegment(note.name) + extension),
      workspaceFolderPath: workspacePath(note.parentFolderId),
    })),
    files: selectedFiles.map(file => ({
      ...file, path: paths(file.parentFolderId, file.name), workspacePath: file.path,
    })),
    warningPath: paths(null, '_export-warnings.txt'),
  }
}

async function latestNoteContent(note: typeof notes.$inferSelect) {
  const active = await readActiveCollabDocContent(note.id)
  return active.status === 'active' ? active.content : note.content
}

async function buildExportNotification(
  userId: string,
  workspaceId: string,
  exportId: string,
  name: string,
) {
  const type = 'export.completed'
  if (!(await shouldAppNotification(userId, type))) {
    return null
  }

  return {
    id: crypto.randomUUID(),
    userId,
    workspaceId,
    type,
    title: `Export for "${name}" ready`,
    body: null,
    actionUrl: `/api/workspaces/${workspaceId}/exports/${exportId}/content`,
    resourceType: 'export',
    resourceId: exportId,
    data: {},
    readAt: null,
    archivedAt: null,
    createdAt: new Date().toISOString(),
  } satisfies typeof notifications.$inferInsert
}

export async function sendExportNotificationEmail(job: JobLease, exportId: string) {
  const row = await db.query.exportArtifacts.findFirst({ where: eq(exportArtifacts.id, exportId) })
  if (!row || row.status !== 'done' || isExportPastExpiry(row)) return
  const { createdByUserId: userId, workspaceId, name } = row
  try {
    await assertUserActive(userId)
    await getAuthorizedExport(userId, workspaceId, exportId)
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return
    throw error
  }
  if (!(await shouldEmailNotification(userId, 'export.completed'))) {
    return
  }

  const recipient = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { email: true, emailVerified: true },
  })
  if (!recipient?.email || !recipient.emailVerified) {
    return
  }

  const subject = 'Your export is ready'
  const url = buildAppUrl(`/api/workspaces/${workspaceId}/exports/${exportId}/content`)
  const headline = 'Your export is ready'
  const body = `Your export for "${name}" is ready. Use the button below to download your file(s).`
  const cta = 'Download export'
  const { ActionEmailTemplate } = await import('@/server/email/action-template')
  const html = await render(
    ActionEmailTemplate({
      actionLabel: cta,
      actionUrl: url,
      preview: subject,
      headline,
      body,
      to: recipient.email,
    }),
  )
  await checkLease(job)
  await sendEmail({
    idempotencyKey: job.id,
    to: recipient.email,
    subject,
    html,
    text: `${headline}

${body}

${cta}: ${url}

or copy and paste this URL into your browser:

${url}

This email was intended for ${recipient.email}. If you think this is a mistake, you can safely ignore this email.`,
  })
}

function exportFileName(name: string, _format: string) {
  return `${safePathSegment(name || 'export')}.zip`
}

export function isExportJobPayload(payload: unknown): payload is ExportJobPayload {
  return typeof payload === 'object' && payload !== null && typeof (payload as ExportJobPayload).exportId === 'string'
}
