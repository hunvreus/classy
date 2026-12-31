import { noteShortestAliases } from '@classy/contracts/workspace-links'
import { eq } from 'drizzle-orm'

import { db } from '@/db'
import { notes, noteStates, type EventData } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { actingUserRef as userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { checkpointCollabNotes, invalidateCollabResourceAccess } from '@/server/collab/invalidation'
import { initialDocState } from '@/server/collab/snapshot'
import { writeNoteDocContent } from '@/server/collab/state'
import { retryUniqueName, runUniqueMutation } from '@/server/db-errors'
import { recordEvent, type ActivityEvent } from '@/server/events/service'
import { queueRename } from '@/server/refs/queue'
import { runPendingRename } from '@/server/refs/rename'
import { removeEntryRefs } from '@/server/refs/indexing'
import { reindexNoteRefs, reconcileTargetRefs } from '@/server/refs/service'
import {
  defaultNote, insertNewNote, requireEntryParent, restoreParent,
} from './entry'
import { userVersionActor } from './history'
import { assertResourceWorkspace, setResourceFavorite, withNoteMetadata } from './metadata'
import { availableEntryName } from './names'
import { noteHistory } from './note-history'
import { folderPath, requireActiveFolder } from './path'
import {
  canManageWorkspace, requireNoteAccess, requireNotePermission, type AccessLevel,
} from './permissions'
import { deleteResourceVisits } from './visit'

type NoteRow = typeof notes.$inferSelect

async function workspaceNote(userId: string, workspaceId: string, noteId: string, level: AccessLevel, includeDeleted = false) {
  const access = await requireNoteAccess(userId, noteId, level, { includeDeleted })
  assertResourceWorkspace(access.note.workspaceId, workspaceId, 'Note not found')
  return access
}

function noteEvent(
  userId: string,
  note: Pick<NoteRow, 'id' | 'workspaceId' | 'parentFolderId'>,
  type: Extract<ActivityEvent['type'], `note.${string}`>,
  data: EventData,
) {
  return recordEvent({
    type, data, actor: userActorRef(userId), workspaceId: note.workspaceId,
    resource: { type: 'note', id: note.id },
    parentResource: note.parentFolderId ? { type: 'folder', id: note.parentFolderId } : null,
  })
}

async function publishCreation(userId: string, note: NoteRow, source?: NoteRow) {
  const { name, parentFolderId, workspaceId } = note
  await reconcileTargetRefs({ actor: userActorRef(userId), workspaceId, aliases: noteShortestAliases(name) })
  await noteEvent(userId, note, 'note.created', {
    name, parentFolderId, ...(source && { sourceNoteId: source.id, sourceName: source.name }),
  })
  if (source) {
    await noteEvent(userId, source, 'note.duplicated', { name: source.name, copyNoteId: note.id, copyName: name })
  }
}

export async function createNoteForUser(userId: string, parentFolderId: string | null, workspaceId: string) {
  const { note, accessLevel, role } = await retryUniqueName(() => db.transaction(async tx => {
    const access = await requireEntryParent(tx, userId, workspaceId, parentFolderId)
    const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'note', defaultNote.name)
    const note = await insertNewNote(tx, {
      workspaceId, parentFolderId, id: crypto.randomUUID(), name, content: defaultNote.content,
    }, userActorRef(userId), 'create')
    await tx.insert(noteStates).values({
      noteId: note.id, updatedAt: note.updatedAt, ydoc: await initialDocState(note.content),
    })
    return { note, ...access }
  }))
  await publishCreation(userId, note)
  return withNoteMetadata(userId, note, accessLevel, role)
}

export async function getNoteForUser(userId: string, noteId: string, workspaceId: string) {
  try {
    const { note, accessLevel, role } = await workspaceNote(userId, workspaceId, noteId, 'view')
    return withNoteMetadata(userId, note, accessLevel, role)
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error
    const { note, accessLevel } = await workspaceNote(userId, workspaceId, noteId, 'view', true)
    if (!note.deletedAt) throw error
    return deletedNoteMetadata(userId, note, accessLevel)
  }
}

export async function listNoteHistoryForUser(userId: string, noteId: string, workspaceId: string) {
  const { note } = await workspaceNote(userId, workspaceId, noteId, 'view')
  return noteHistory(note)
}

export async function duplicateNoteForUser(userId: string, noteId: string, workspaceId: string) {
  const { note: source } = await workspaceNote(userId, workspaceId, noteId, 'edit')
  const { note, accessLevel, role } = await retryUniqueName(() => db.transaction(async tx => {
    const access = await requireNotePermission(userId, noteId, 'edit', { reader: tx, expected: source })
    if (!source.parentFolderId && !access.role) throw new ApiError(404, 'Note not found')
    if (access.role) await requireActiveFolder(workspaceId, source.parentFolderId, tx)
    const parent = access.role ? access : await requireEntryParent(tx, userId, workspaceId, source.parentFolderId)
    const name = await availableEntryName(tx, source, 'note', source.name)
    const note = await insertNewNote(tx, {
      id: crypto.randomUUID(), workspaceId, name,
      locked: source.locked, parentFolderId: source.parentFolderId, content: source.content,
    }, userActorRef(userId), 'duplicate')
    return { note, accessLevel: parent.accessLevel, role: parent.role }
  }))
  await reindexNoteRefs(note)
  await publishCreation(userId, note, source)
  return withNoteMetadata(userId, note, accessLevel, role)
}

export async function moveNoteForUser(userId: string, noteId: string, parentFolderId: string | null, workspaceId: string) {
  const { note, name, oldSourceFolderPath, newSourceFolderPath } = await retryUniqueName(() => db.transaction(async tx => {
    const { note, role } = await requireNotePermission(userId, noteId, 'full_access', { reader: tx })
    assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
    if (parentFolderId || !role) await requireEntryParent(tx, userId, workspaceId, parentFolderId, true)
    const oldSourceFolderPath = await folderPath(workspaceId, note.parentFolderId, tx)
    const newSourceFolderPath = await folderPath(workspaceId, parentFolderId, tx)
    const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'note', note.name, note.id)
    const updatedAt = new Date().toISOString()
    await tx.update(notes).set({ parentFolderId, name, updatedAt }).where(eq(notes.id, note.id))
    await queueRename(tx, { workspaceId, noteId, name, actor: userActorRef(userId) }, true)
    return { note, name, oldSourceFolderPath, newSourceFolderPath }
  }))
  if (parentFolderId !== note.parentFolderId) {
    await invalidateCollabResourceAccess({ workspaceId, resourceType: 'note', resourceId: noteId })
  }
  const oldPath = oldSourceFolderPath ? `${oldSourceFolderPath}/${note.name}` : note.name
  const newPath = newSourceFolderPath ? `${newSourceFolderPath}/${name}` : name
  await runPendingRename('note', note.id)

  await noteEvent(userId, { ...note, parentFolderId }, 'note.moved', {
    name, oldName: note.name, oldParentFolderId: note.parentFolderId, parentFolderId, oldPath, newPath,
  })
  // The destination can change both inherited access and the note's relative links.
  return getNoteForUser(userId, noteId, workspaceId)
}

export async function updateNoteContentForUser(userId: string, noteId: string, content: string, workspaceId: string, expectedContent?: string) {
  const { note, accessLevel } = await workspaceNote(userId, workspaceId, noteId, 'edit')
  if (note.locked || (expectedContent !== undefined && expectedContent !== note.content)) {
    throw new ApiError(409, 'Note changed or locked', undefined, 'stale_base')
  }
  const now = new Date().toISOString()
  const updatedNote = await writeNoteDocContent({
    actor: { kind: 'user', userId },
    baseContent: note.content,
    content,
    note,
    versionActors: [userVersionActor(userId, now)],
  })

  if (note.name !== updatedNote.name) {
    await noteEvent(userId, updatedNote, 'note.renamed', {
      name: updatedNote.name, oldName: note.name, parentFolderId: note.parentFolderId,
    })
  }

  return withNoteMetadata(userId, updatedNote, accessLevel)
}

async function prepareNoteTransition(userId: string, noteId: string, workspaceId: string, change: 'lock' | 'unlock' | 'trash') {
  const minimum = change === 'trash' ? 'full_access' : 'edit'
  const check = (includeDeleted = false) => workspaceNote(userId, workspaceId, noteId, minimum, includeDeleted)
  const before = await check()
  if (change === 'unlock' || before.note.locked) return before

  // A checkpoint can update the name, timestamp and content. Read the new
  // version and recheck access before entering the directory transaction.
  await checkpointCollabNotes(workspaceId, [noteId], { closeEditors: true })
  const current = await check(true)
  if (current.note.deletedAt || current.note.parentFolderId !== before.note.parentFolderId) {
    throw new ApiError(409, 'Entry changed. Refresh and try again.')
  }
  return current
}

export async function updateNoteLocksForUser(userId: string, noteId: string, input: { locked: boolean }, workspaceId: string) {
  const { locked } = input
  const { note, accessLevel } = await prepareNoteTransition(userId, noteId, workspaceId, locked ? 'lock' : 'unlock')
  if (locked === note.locked) return withNoteMetadata(userId, note, accessLevel)
  const updatedAt = new Date().toISOString()

  await db.transaction(async tx => {
    await requireNotePermission(userId, noteId, 'edit', { reader: tx, expected: note })
    await tx.update(notes).set({ locked, updatedAt }).where(eq(notes.id, note.id))
  })

  if (locked) await invalidateCollabResourceAccess({ workspaceId, resourceType: 'note', resourceId: noteId })
  await noteEvent(userId, note, locked ? 'note.locked' : 'note.unlocked', { name: note.name, locked })
  return withNoteMetadata(userId, {
    ...note,
    locked,
    updatedAt,
  }, accessLevel)
}

export async function updateNoteFavoriteForUser(
  userId: string,
  noteId: string,
  favorite: boolean,
  workspaceId: string,
) {
  const { note, accessLevel } = await workspaceNote(userId, workspaceId, noteId, 'view')
  await setResourceFavorite(userId, note.workspaceId, 'note', note.id, favorite)
  const nextNote = await withNoteMetadata(userId, note, accessLevel)
  return { ...nextNote, favorite }
}

export async function deleteNoteForUser(userId: string, noteId: string, workspaceId: string) {
  const { note, accessLevel } = await prepareNoteTransition(userId, noteId, workspaceId, 'trash')
  const deletedAt = new Date().toISOString()
  const publish = await db.transaction(async tx => {
    await requireNotePermission(userId, noteId, 'full_access', { reader: tx, expected: note })
    const notify = await removeEntryRefs(tx, workspaceId, { noteIds: [noteId] })
    await tx.update(notes).set({ deletedAt, deletedBy: userId, updatedAt: deletedAt }).where(eq(notes.id, noteId))
    await deleteResourceVisits('note', noteId, tx)
    return notify
  })
  publish()
  await invalidateCollabResourceAccess({ workspaceId, resourceType: 'note', resourceId: noteId })

  await noteEvent(userId, note, 'note.trashed', { name: note.name, parentFolderId: note.parentFolderId })
  return deletedNoteMetadata(userId, { ...note, deletedAt, deletedBy: userId, updatedAt: deletedAt }, accessLevel)
}

async function deletedNoteMetadata(userId: string, note: NoteRow, level: AccessLevel) {
  const deletedBy = note.deletedBy
    ? await db.query.user.findFirst({ where: eq(user.id, note.deletedBy), columns: { name: true } })
    : null
  return { ...await withNoteMetadata(userId, note, level), deletedByName: deletedBy?.name ?? null }
}

export async function permanentlyDeleteNoteForUser(userId: string, noteId: string, workspaceId: string) {
  const { note } = await requireNotePermission(userId, noteId, 'full_access', { includeDeleted: true })
  if (!note.deletedAt || note.workspaceId !== workspaceId) throw new ApiError(404, 'Note not found')
  await db.transaction(async tx => {
    const { role } = await requireNotePermission(userId, noteId, 'full_access', {
      reader: tx, includeDeleted: true, expected: note,
    })
    if (!role || !canManageWorkspace(role)) throw new ApiError(403, 'Forbidden')
    await tx.delete(notes).where(eq(notes.id, note.id))
    await deleteResourceVisits('note', note.id, tx)
  })
}

export async function restoreNoteForUser(userId: string, noteId: string, workspaceId: string) {
  const { note } = await workspaceNote(userId, workspaceId, noteId, 'full_access', true)

  if (!note.deletedAt) {
    return withNoteMetadata(userId, note, 'full_access')
  }

  const updatedAt = new Date().toISOString()
  const { parentFolderId, name } = await runUniqueMutation(() => db.transaction(async tx => {
    await requireNotePermission(userId, noteId, 'full_access', { reader: tx, includeDeleted: true, expected: note })
    const parentFolderId = await restoreParent(tx, userId, 'note', note)
    const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'note', note.name, note.id)
    await tx.update(notes)
      .set({ parentFolderId, name, deletedAt: null, deletedBy: null, updatedAt })
      .where(eq(notes.id, note.id))
    return { parentFolderId, name }
  }))
  const restored = { ...note, parentFolderId, name, deletedAt: null, deletedBy: null, updatedAt }
  await reindexNoteRefs(restored)
  await reconcileTargetRefs({ actor: userActorRef(userId), workspaceId, aliases: noteShortestAliases(name) })
  await noteEvent(userId, restored, 'note.restored', {
    name, oldName: note.name, oldParentFolderId: note.parentFolderId, parentFolderId,
  })
  return withNoteMetadata(userId, restored, 'full_access')
}
