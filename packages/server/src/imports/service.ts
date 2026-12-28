import { Readable } from 'node:stream'

import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm'

import { db } from '@/db'
import { folders, imports, jobs, notifications, type ImportCounts, type ImportOptions } from '@/db/app-schema'
import { assertUserActive } from '@/server/admin/service'
import { ApiError } from '@/server/api-error'
import { applyImport } from '@/server/imports/apply'
import { buildObsidianImportPlan } from '@/server/imports/obsidian'
import { checkLease, createQueuedJobRow, leasedWrite, type JobLease } from '@/server/jobs/service'
import { pruneObjects } from '@/server/storage/cleanup'
import { deleteObject, readObject, writeObject } from '@/server/storage/object-store'
import { indexImportedEntries } from '@/server/refs/indexing'
import {
  requireFolderAccess,
  requireWorkspaceMembership,
  requireWorkspaceRole,
} from '@/server/workspace/permissions'
import { normalizeImportArtifact, type ImportSource } from '@/server/imports/artifact'
import { shouldAppNotification } from '@/server/notifications/service'
import { publishUserEvent } from '@/server/user/events'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { folderPath } from '@/server/workspace/path'

type CreateImportInput = {
  destinationFolderId?: string | null
  files: Array<File>
  includeAttachments?: boolean
  rewriteLinks?: boolean
  source: ImportSource
  workspaceId: string
}

type ImportJobPayload = {
  importId: string
  destinationFolderId?: string | null
}

type FolderTarget = {
  id: string | null
  name: string
  path: string
}

export function isImportJobPayload(value: unknown): value is ImportJobPayload {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Record<string, unknown>
  return typeof record.importId === 'string'
}

export async function createImportForUser(userId: string, input: CreateImportInput) {
  if (input.source !== 'markdown' && input.source !== 'obsidian') {
    throw new ApiError(400, 'Unsupported import source')
  }
  await requireWorkspaceRole(userId, input.workspaceId, ['owner', 'admin'])
  const destinationFolderId = await requireImportDestinationAccess(
    userId,
    input.workspaceId,
    input.destinationFolderId ?? null,
  )
  const artifact = await normalizeImportArtifact(input.source, input.files)

  const id = crypto.randomUUID()
  const originalFileName = artifact.originalFileName
  const storageKey = `${input.workspaceId}/${id}/${originalFileName}`
  await writeObject('imports', storageKey, artifact.bytes)

  const now = new Date().toISOString()
  const options = {
    includeAttachments: input.includeAttachments ?? true,
    rewriteLinks: input.rewriteLinks ?? true,
  } satisfies ImportOptions
  const row = {
    id,
    workspaceId: input.workspaceId,
    createdByUserId: userId,
    jobId: null,
    source: input.source,
    originalFileName,
    status: 'queued',
    destinationFolderId,
    storageKey,
    options,
    counts: emptyCounts(),
    report: { warnings: [] },
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  } satisfies typeof imports.$inferInsert
  const job = createQueuedJobRow({
    queue: 'imports',
    type: 'import.create',
    payload: { importId: id, destinationFolderId },
    maxAttempts: 2,
  })

  const queuedImport = { ...row, jobId: job.id }
  await db.transaction(async (tx) => {
    await tx.insert(jobs).values(job)
    await tx.insert(imports).values(queuedImport)
  })
  return queuedImport
}

export async function listWorkspaceImportsForUser(userId: string, workspaceId: string) {
  await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin'])

  const rows = await db.query.imports.findMany({
    where: and(eq(imports.workspaceId, workspaceId), ne(imports.source, 'files')),
    orderBy: [desc(imports.createdAt)],
    limit: 50,
  })
  return rows.map(({ report, ...row }) => ({
    ...row,
    report: { warnings: report.warnings ?? [] },
  }))
}

async function requireImportDestinationAccess(userId: string, workspaceId: string, destinationFolderId: string | null) {
  if (!destinationFolderId) {
    await requireWorkspaceMembership(userId, workspaceId)
    return null
  }

  const { folder } = await requireFolderAccess(userId, destinationFolderId, 'edit')
  if (folder.workspaceId !== workspaceId) {
    throw new ApiError(404, 'Import destination folder not found')
  }
  return folder.id
}

export async function performImportJob(
  payload: ImportJobPayload,
  options?: { finalAttempt?: boolean; job?: JobLease },
) {
  const job = options?.job
  const row = await db.query.imports.findFirst({
    where: eq(imports.id, payload.importId),
  })

  if (!row || row.status === 'done') {
    return
  }

  await updateImport(job, row.id, { status: 'running', error: null, updatedAt: new Date().toISOString() })

  try {
    await assertUserActive(row.createdByUserId)
    await requireWorkspaceRole(row.createdByUserId, row.workspaceId, ['owner', 'admin'])
    const plannedFolder = payload.destinationFolderId ?? row.report.allocation?.destinationFolderId
    if (plannedFolder && plannedFolder !== row.destinationFolderId) throw new Error('Import destination folder is missing')
    await requireImportDestinationAccess(row.createdByUserId, row.workspaceId, row.destinationFolderId)
    if (!row.storageKey) {
      throw new Error('Import zip is missing')
    }

    const destination = await resolveImportDestination(row)
    const zipBytes = await streamToBuffer(await readObject('imports', row.storageKey))
    const parsedPlan = await buildObsidianImportPlan(zipBytes, {
      includeAttachments: row.options.includeAttachments ?? true,
      rewriteLinks: false,
    })
    const { allocation, counts, fileIds, warnings } = await applyImport({
      trigger: 'import', userId: row.createdByUserId, workspaceId: row.workspaceId, job, destination,
      rewriteLinks: row.options.rewriteLinks ?? true,
      previous: row.report.allocation,
      save: (allocation, warnings) => updateImport(job, row.id, {
        report: { allocation, warnings },
        updatedAt: new Date().toISOString(),
      }),
    }, parsedPlan)

    await checkLease(job)
    await indexImportedEntries(row.workspaceId, allocation, fileIds, job)
    const finishedAt = new Date().toISOString()
    const notification = await buildImportNotification(row, counts)
    await leasedWrite(job, async (tx) => {
      await tx
        .update(imports)
        .set({
          status: 'done',
          counts,
          report: { allocation, warnings },
          error: null,
          updatedAt: finishedAt,
          finishedAt,
        })
        .where(eq(imports.id, row.id))

      if (notification) {
        await tx.insert(notifications).values(notification)
      }
    })
    publishUserEvent({
      type: 'imports.invalidate',
      userId: row.createdByUserId,
      workspaceId: row.workspaceId,
    })
    publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId: row.workspaceId })
    if (notification) {
      publishUserEvent({ type: 'notifications.invalidate', userId: row.createdByUserId })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await updateImport(job, row.id, {
      status: options?.finalAttempt ? 'failed' : 'queued',
      error: message.slice(0, 1000),
      updatedAt: new Date().toISOString(),
      finishedAt: options?.finalAttempt ? new Date().toISOString() : null,
    })
    publishUserEvent({
      type: 'imports.invalidate',
      userId: row.createdByUserId,
      workspaceId: row.workspaceId,
    })
    if (options?.finalAttempt && row.storageKey) await removeArchive(row.storageKey)
    throw error
  }
  if (row.storageKey) await removeArchive(row.storageKey)
}

// A terminal import no longer needs its source. A failed object deletion
// cannot undo the committed result. The periodic scan will retry it.
async function removeArchive(key: string) {
  await deleteObject('imports', key).catch(error => console.error('[imports] archive cleanup failed', error))
}

export function cleanupImportObjects(now?: string) {
  return pruneObjects('imports', async () => {
    const rows = await db.select({ key: imports.storageKey }).from(imports)
      .where(inArray(imports.status, ['queued', 'running']))
    return new Set(rows.map(row => row.key))
  }, { now })
}

async function resolveImportDestination(row: typeof imports.$inferSelect): Promise<FolderTarget> {
  if (!row.destinationFolderId) {
    return { id: null, name: 'Workspace root', path: '' }
  }

  const folder = await db.query.folders.findFirst({
    where: and(
      eq(folders.workspaceId, row.workspaceId),
      eq(folders.id, row.destinationFolderId),
      isNull(folders.deletedAt),
    ),
  })
  if (!folder) {
    throw new Error('Import destination folder is missing')
  }
  return { id: folder.id, name: folder.name, path: await folderPath(row.workspaceId, folder.id) }
}

function emptyCounts(): ImportCounts {
  return {
    attachments: 0,
    folders: 0,
    linksRewritten: 0,
    notes: 0,
    skipped: 0,
    warnings: 0,
  }
}

async function updateImport(
  job: JobLease | undefined,
  importId: string,
  values: Partial<typeof imports.$inferInsert>,
) {
  await leasedWrite(job, async (tx) => {
    await tx.update(imports).set(values).where(eq(imports.id, importId))
  })
}

async function buildImportNotification(row: typeof imports.$inferSelect, counts: ImportCounts) {
  const type = 'import.completed'
  if (!(await shouldAppNotification(row.createdByUserId, type))) {
    return null
  }

  return {
    id: crypto.randomUUID(),
    userId: row.createdByUserId,
    workspaceId: row.workspaceId,
    type,
    title: `Import for "${row.originalFileName}" complete`,
    body: importNotificationBody(counts),
    actionUrl: `/settings/workspaces/${row.workspaceId}#imports`,
    resourceType: 'import',
    resourceId: row.id,
    data: { counts },
    readAt: null,
    archivedAt: null,
    createdAt: new Date().toISOString(),
  } satisfies typeof notifications.$inferInsert
}

function importNotificationBody(counts: ImportCounts) {
  const parts: Array<string> = []
  if (counts.notes > 0) {
    parts.push(counts.notes === 1 ? '1 note' : `${counts.notes} notes`)
  }
  if (counts.folders > 0) {
    parts.push(counts.folders === 1 ? '1 folder' : `${counts.folders} folders`)
  }
  if (counts.attachments > 0) {
    parts.push(counts.attachments === 1 ? '1 file' : `${counts.attachments} files`)
  }
  if (counts.warnings > 0) {
    parts.push(counts.warnings === 1 ? '1 warning' : `${counts.warnings} warnings`)
  }
  return parts.length > 0 ? parts.join(', ') : 'No items added'
}

async function streamToBuffer(stream: Readable) {
  const chunks: Array<Buffer> = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
