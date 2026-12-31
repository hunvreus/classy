import { extname } from 'node:path'
import { skippedFiles, type ImportWarning } from '@classy/contracts/imports'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { db } from '@/db'
import type { Transaction } from '@/db/operations'
import { files, folders, notes, noteStates, workspaces, type ImportAllocation, type ImportAllocationEntry } from '@/db/app-schema'
import { updateOutline } from '@/db/note-outlines'
import { allowedCategories, fileCategoryLabels, fileTypeForExtension, type AllowedFileCategories } from '@/lib/workspace/file-types'
import { ApiError } from '@/server/api-error'
import { NameConflict, retryUniqueName } from '@/server/db-errors'
import { deployment, type CapacityReader } from '@/server/deployment'
import { availableFileName } from '@/server/files/names'
import { newFileKey, releaseFileObjects } from '@/server/files/objects'
import { validateAttachment } from '@/server/files/validation'
import { buildImportAllocation, importTargetPaths } from '@/server/imports/allocation'
import { rewriteObsidianImportLinks, type ObsidianAttachmentEntry, type ObsidianImportPlan } from '@/server/imports/obsidian'
import { checkLease, leasedWrite, type JobLease } from '@/server/jobs/service'
import { writeObject } from '@/server/storage/object-store'
import { insertNewNote, requireEntryParent } from '@/server/workspace/entry'
import { requireWorkspaceRole } from '@/server/workspace/permissions'
import { folderPath, requireActiveFolder } from '@/server/workspace/path'
import { insertVersionSnapshot, userVersionActor } from '@/server/workspace/history'
import { availableEntryName, entryNamesTaken, siblingNames } from '@/server/workspace/names'

type ImportTarget = {
  workspaceId: string
  userId: string
  destination: { id: string | null; path: string }
} & (
  | { trigger: 'upload'; contentTypes: ReadonlyMap<string, string> }
  | {
    trigger: 'import'
    job?: JobLease
    rewriteLinks: boolean
    previous?: ImportAllocation
    save: (allocation: ImportAllocation, warnings: ImportWarning[]) => Promise<void>
  }
)

type Attachment = ObsidianAttachmentEntry & { type: NonNullable<ReturnType<typeof fileTypeForExtension>> }

// Reject bad files before assigning paths or rewriting links to them.
function supportedAttachments(
  plan: ObsidianImportPlan,
  allowed: AllowedFileCategories,
  contentTypes?: ReadonlyMap<string, string>,
) {
  const attachments: Attachment[] = []
  for (const file of plan.attachments) {
    const { path } = file
    const type = fileTypeForExtension(extname(file.name).slice(1).toLowerCase(), contentTypes?.get(path) || file.mimeType)
    if (!type) {
      plan.warnings.push({ path, code: 'unsupported_type', message: 'Unsupported attachment type skipped' })
      continue
    }
    if (!allowed[type.category]) {
      plan.warnings.push({ path, code: 'uploads_disabled', message: `${fileCategoryLabels[type.category]} uploads are disabled for this workspace` })
      continue
    }
    try {
      validateAttachment(file.bytes, type)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 400)) throw error
      plan.warnings.push({ path, code: 'invalid_file', message: error.message })
      continue
    }
    attachments.push({ ...file, type })
  }
  return attachments
}

async function committedEntries(workspaceId: string, previous?: ImportAllocation) {
  const committed = new Map<string, Pick<ImportAllocationEntry, 'name' | 'parentId'>>()
  if (!previous) return committed
  for (const [table, targets] of [[folders, previous.folders], [files, previous.attachments], [notes, previous.notes]] as const) {
    for (let i = 0; i < targets.length; i += 64) {
      const ids = targets.slice(i, i + 64).map(target => target.id)
      const rows = await db.select({ id: table.id, name: table.name, parentId: table.parentFolderId, deletedAt: table.deletedAt })
        .from(table).where(and(eq(table.workspaceId, workspaceId), inArray(table.id, ids)))
      for (const row of rows) {
        if (row.deletedAt) throw new ApiError(409, 'An imported item was moved to Trash')
        committed.set(row.id, row)
      }
    }
  }
  return committed
}

// The destination or imported folders may have moved since planning.
async function updateImportPaths(workspaceId: string, allocation: ImportAllocation) {
  const paths = new Map<string | null, string>([[null, '']])
  for (const target of [...allocation.folders, ...allocation.attachments, ...allocation.notes]) {
    let parent = paths.get(target.parentId)
    if (parent === undefined) {
      parent = await folderPath(workspaceId, target.parentId)
      paths.set(target.parentId, parent)
    }
    target.path = parent ? parent + '/' + target.name : target.name
  }
}

export async function applyImport(input: ImportTarget, parsed: ObsidianImportPlan) {
  const { workspaceId, destination } = input
  let previous = input.trigger === 'import' ? input.previous : undefined
  const workspace = await db.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
    columns: { config: true },
  })
  const allowed = allowedCategories(workspace?.config?.files?.allowed)
  const plan = { ...parsed, warnings: [...parsed.warnings] }
  const attachments = supportedAttachments(plan, allowed, input.trigger === 'upload' ? input.contentTypes : undefined)
  plan.attachments = attachments
  return retryUniqueName(async () => {
    const committed = await committedEntries(workspaceId, previous)
    const allocation = await buildImportAllocation({
      destination, plan, previous, committed,
      singleName: async (kind, parentFolderId, desired) => {
        if (kind === 'file') return availableFileName(db, workspaceId, parentFolderId, desired)
        // A loose note can try its sanitized name directly. The batch checks
        // it before inserting. Only a conflict needs a suffix lookup.
        if (input.trigger === 'upload' && !previous) return desired
        return availableEntryName(db, { workspaceId, parentFolderId }, 'note', desired)
      },
      entryNames: async parentFolderId => [
        ...await siblingNames(db, folders, { workspaceId, parentFolderId }),
        ...await siblingNames(db, notes, { workspaceId, parentFolderId }),
      ],
      fileNames: parentFolderId => siblingNames(db, files, { workspaceId, parentFolderId }),
    })
    const prior = previous
    previous = allocation
    // Persist IDs before the first write. On retries keep the previous paths
    // available until any already-imported links have been reconciled.
    if (!prior && input.trigger === 'import') await input.save(allocation, plan.warnings)
    return writeImport(input, allocation, committed, { ...plan, attachments, warnings: [...plan.warnings] }, prior)
  })
}

async function requireDestination(tx: Transaction, input: ImportTarget, parentFolderId: string | null) {
  const { userId, workspaceId } = input
  if (input.trigger === 'upload') {
    await requireEntryParent(tx, userId, workspaceId, parentFolderId)
  } else {
    await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin'], tx)
    await requireActiveFolder(workspaceId, parentFolderId, tx)
  }
}

async function checkAllocation(
  tx: Transaction, input: ImportTarget, parentFolderId: string | null, names: string[],
) {
  await requireDestination(tx, input, parentFolderId)
  const parent = { workspaceId: input.workspaceId, parentFolderId }
  if (await entryNamesTaken(tx, parent, names)) throw new NameConflict()
}

async function writeImport(
  input: ImportTarget,
  allocation: ImportAllocation,
  committed: ReadonlyMap<string, unknown>,
  plan: Omit<ObsidianImportPlan, 'attachments'> & { attachments: Attachment[] },
  prior?: ImportAllocation,
) {
  const { workspaceId, userId, trigger } = input
  const job = input.trigger === 'import' ? input.job : undefined
  const { attachments, warnings } = plan
  for (const target of allocation.folders) {
    job?.signal?.throwIfAborted()
    if (committed.has(target.id)) continue
    const now = new Date().toISOString()
    await leasedWrite(job, async tx => {
      await checkAllocation(tx, input, target.parentId, [target.name])
      await tx.insert(folders).values({
        id: target.id, workspaceId, name: target.name, parentFolderId: target.parentId,
        createdAt: now, updatedAt: now,
      })
    })
  }

  const attachmentTargets = new Map(allocation.attachments.map(target => [target.sourcePath, target]))
  const addedFiles: Attachment[] = []
  let capacityFailure: ApiError | undefined
  const fileIds: string[] = []
  for (const file of attachments) {
    job?.signal?.throwIfAborted()
    const target = attachmentTargets.get(file.normalizedPath)
    if (!target) {
      // Workspace settings can change between attempts. Reuse only the original allocation.
      warnings.push({ path: file.path, code: 'uploads_disabled', message: 'File excluded from the original import' })
      continue
    }
    if (!committed.has(target.id)) {
      const refusal = await createAttachment(input, target, file, job)
      if (refusal) {
        capacityFailure ??= refusal
        warnings.push({ path: file.path, code: 'capacity_exceeded', message: refusal.message })
        continue
      }
    }
    addedFiles.push(file)
    fileIds.push(target.id)
  }

  // Failed direct uploads must still return the plan limit status. Preserve
  // per-file reports for imports and for batches that made partial progress.
  if (trigger === 'upload' && capacityFailure && !fileIds.length && !plan.notes.length && !allocation.folders.length) {
    throw capacityFailure
  }
  await updateImportPaths(workspaceId, allocation)
  plan.attachments = addedFiles
  const { pending, linksRewritten } = await prepareNotes(input, plan, allocation, committed, prior)
  if (prior && input.trigger === 'import') await input.save(allocation, warnings)

  for (const [parentFolderId, siblings] of pending) {
    for (const batch of noteBatches(siblings)) {
      await leasedWrite(job, async tx => {
        await checkAllocation(tx, input, parentFolderId, batch.map(item => item.target.name))
        for (const { target, content } of batch) {
          await insertNewNote(tx, {
            id: target.id, workspaceId, name: target.name, content, parentFolderId,
          }, { kind: 'user', userId }, trigger)
        }
      })
    }
  }
  const counts = {
    attachments: fileIds.length,
    folders: allocation.folders.length,
    linksRewritten,
    notes: plan.notes.length,
    warnings: warnings.length,
    skipped: skippedFiles(warnings),
  }
  return { allocation, counts, fileIds, warnings }
}

type PendingNote = { target: ImportAllocationEntry; content: string }

async function prepareNotes(
  input: ImportTarget,
  plan: ObsidianImportPlan,
  allocation: ImportAllocation,
  committed: ReadonlyMap<string, unknown>,
  prior?: ImportAllocation,
) {
  const targets = new Map(allocation.notes.map(target => [target.sourcePath, target]))
  const rewrite = input.trigger === 'upload' || input.rewriteLinks
  const paths = importTargetPaths(allocation)
  const source = rewrite ? rewriteObsidianImportLinks(plan, paths) : plan
  const oldPaths = prior && rewrite && allocation.notes.some(note => committed.has(note.id))
    ? importTargetPaths(prior)
    : undefined
  const before = oldPaths && [...paths].some(([path, target]) => target !== oldPaths.get(path))
    ? rewriteObsidianImportLinks({ ...plan, warnings: [] }, oldPaths)
    : undefined

  // Group only the writes. Allocation, link rewriting and reports stay in
  // archive order even when the archive alternates between folders.
  const pending = new Map<string | null, PendingNote[]>()
  for (const [i, note] of source.notes.entries()) {
    const target = targets.get(note.normalizedPath)
    if (!target) throw new Error(`Import allocation is missing for note: ${note.path}`)
    if (!committed.has(target.id)) {
      const entry = { target, content: note.content }
      const siblings = pending.get(target.parentId)
      if (siblings) siblings.push(entry)
      else pending.set(target.parentId, [entry])
      continue
    }
    const old = before?.notes[i].content
    if (old === undefined || old === note.content) continue
    if (!await repairImportedLinks(input, target, old, note.content)) {
      plan.warnings.push({
        path: note.path, code: 'unresolved_link', message: 'An imported destination changed. Check links in this note.',
      })
    }
  }
  return { pending, linksRewritten: source.linksRewritten }
}

// A batch needs one parent access check. Limit the combined payload while
// allowing a single large note to use its own request.
function* noteBatches(notes: PendingNote[]) {
  let batch: PendingNote[] = []
  let bytes = 0
  for (const note of notes) {
    const size = Buffer.byteLength(note.content)
    if (batch.length && (batch.length >= 16 || bytes + size > 512 * 1024)) {
      yield batch
      batch = []
      bytes = 0
    }
    batch.push(note)
    bytes += size
  }
  if (batch.length) yield batch
}

// A later batch may have lost a name that an earlier batch linked to.
// Only repair the exact text we imported, before a room or user takes over.
async function repairImportedLinks(input: ImportTarget, target: ImportAllocationEntry, before: string, content: string) {
  const { userId, workspaceId } = input
  return leasedWrite(input.trigger === 'import' ? input.job : undefined, async tx => {
    await requireDestination(tx, input, target.parentId)
    const [untouched] = await tx.select({ id: notes.id }).from(notes)
      .leftJoin(noteStates, eq(noteStates.noteId, notes.id))
      .where(and(
        eq(notes.id, target.id), eq(notes.workspaceId, workspaceId), eq(notes.name, target.name), eq(notes.content, before),
        eq(notes.updatedAt, notes.createdAt), eq(notes.locked, false), isNull(notes.deletedAt), isNull(noteStates.noteId),
        target.parentId ? eq(notes.parentFolderId, target.parentId) : isNull(notes.parentFolderId),
      ))
    if (!untouched) return false
    const now = new Date().toISOString()
    await tx.update(notes).set({ content, updatedAt: now }).where(eq(notes.id, target.id))
    await updateOutline(tx, { id: target.id, content })
    await insertVersionSnapshot(tx, {
      noteId: target.id, name: target.name, content, trigger: input.trigger, createdAt: now,
      actors: [userVersionActor(userId, now)],
    })
    return true
  })
}

async function createAttachment(
  input: ImportTarget,
  target: ImportAllocationEntry,
  file: Attachment,
  job?: JobLease,
) {
  const { workspaceId, userId } = input
  const size = file.bytes.byteLength
  const capacityError = async (reader: CapacityReader) => {
    try {
      await deployment.checkCapacity?.(reader, workspaceId, { type: 'file', size })
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 413)) return error
      throw error
    }
  }

  const refusal = await capacityError(db)
  if (refusal) return refusal
  await checkLease(job)
  const storageKey = newFileKey(workspaceId, target.id)
  await writeObject('uploads', storageKey, file.bytes)
  let committed = false
  try {
    const rejected = await leasedWrite(job, async tx => {
      await requireDestination(tx, input, target.parentId)
      const refusal = await capacityError(tx)
      if (refusal) return refusal
      const parent = await folderPath(workspaceId, target.parentId, tx)
      const now = new Date().toISOString()
      await tx.insert(files).values({
        id: target.id, workspaceId, parentFolderId: target.parentId, name: target.name,
        path: parent ? parent + '/' + target.name : target.name,
        kind: file.type.kind, mimeType: file.type.mimeType, size, storageKey, state: 'ready',
        createdByUserId: userId, createdAt: now, updatedAt: now,
      })
    })
    committed = !rejected
    return rejected
  } finally {
    if (!committed) await releaseFileObjects([storageKey]).catch(() => {})
  }
}
