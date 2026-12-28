import { checkpointCollabNotes } from '@/server/collab/invalidation'
import { listFolderNoteIds, listFolderTargets, removeEntryRefs } from '@/server/refs/indexing'
import { folderTree } from './folder-tree'
import { releaseFileObjects } from '@/server/files/objects'
import { run, type Transaction } from '@/db/operations'
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'

import { db } from '@/db'
import { files, folders, members, notes, shares, visits } from '@/db/app-schema'
import { insertNote } from '@/db/note-outlines'
import { DEFAULT_NOTE_CONTENT, deriveNoteName } from '@/lib/workspace/names'
import type { ActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { retryUniqueName } from '@/server/db-errors'
import { agentVersionActor, insertVersionSnapshot, userVersionActor } from '@/server/workspace/history'
import { availableEntryName } from './names'
import { requireActiveFolder } from '@/server/workspace/path'
import { requireFolderAccess, requireWorkspaceMembership, requireWorkspaceRole } from '@/server/workspace/permissions'

export const defaultNote = { name: deriveNoteName(DEFAULT_NOTE_CONTENT), content: DEFAULT_NOTE_CONTENT }

type DbQuery = Pick<typeof db, 'query'>

export async function createNoteForWorkspace(
  workspaceId: string,
  parentFolderId: string | null,
  content: string,
  actor: ActorRef,
  trigger: string,
  creation?: {
    name?: string
    reserve: (tx: Transaction, id: string) => Promise<void>
  },
) {
  return retryUniqueName(() =>
    db.transaction(async (tx) => {
      if (!creation) await requireActiveFolder(workspaceId, parentFolderId, tx)
      const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'note', creation?.name ?? deriveNoteName(content))
      const id = crypto.randomUUID()
      if (creation) {
        if (creation.name !== undefined && name !== creation.name) throw new ApiError(409, 'Name unavailable in destination folder')
        await creation.reserve(tx, id)
      }
      return insertNewNote(tx, { id, workspaceId, parentFolderId, name, content }, actor, trigger)
    }),
  )
}

export function insertFirstNote(tx: Transaction, workspaceId: string, actor: ActorRef) {
  return insertNewNote(tx, {
    id: crypto.randomUUID(),
    workspaceId,
    parentFolderId: null,
    ...defaultNote,
  }, actor, 'create')
}

export async function insertNewNote(
  tx: Transaction,
  input: Pick<typeof notes.$inferSelect, 'id' | 'workspaceId' | 'parentFolderId' | 'name' | 'content'> & { locked?: boolean },
  actor: ActorRef,
  trigger: string,
) {
  const now = new Date().toISOString()
  const note = { ...input, locked: input.locked ?? false, deletedAt: null, deletedBy: null, createdAt: now, updatedAt: now }
  await insertNote(tx, note)
  await insertVersionSnapshot(tx, {
    noteId: note.id,
    name: note.name,
    content: note.content,
    actors: [actor.kind === 'agent'
      ? agentVersionActor(actor.agentId, now)
      : { ...userVersionActor(actor.userId, now), desktop: actor.desktop }],
    trigger,
    createdAt: now,
  })
  return note
}

export function createFolderForWorkspace(
  workspaceId: string, parentFolderId: string | null,
  check: (tx: Transaction) => Promise<void> = tx => requireActiveFolder(workspaceId, parentFolderId, tx),
) {
  return retryUniqueName(() => db.transaction(async tx => {
    await check(tx)
    return insertFolder(tx, workspaceId, parentFolderId)
  }))
}

export async function insertFolder(tx: Transaction, workspaceId: string, parentFolderId: string | null) {
  const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'folder', 'Untitled Folder')
  const now = new Date().toISOString()
  const folder = {
    id: crypto.randomUUID(), workspaceId, name, parentFolderId,
    deletedAt: null, deletedBy: null, createdAt: now, updatedAt: now,
  }
  await tx.insert(folders).values(folder)
  return folder
}

export async function requireEntryParent(
  tx: Transaction, userId: string, workspaceId: string, parentFolderId: string | null, moving = false,
) {
  if (!parentFolderId) {
    const { role } = await requireWorkspaceMembership(userId, workspaceId, tx)
    return { accessLevel: 'full_access' as const, role }
  }
  const { workspace, accessLevel, role } = await requireFolderAccess(userId, parentFolderId, 'edit', { reader: tx })
  if (workspace.id !== workspaceId) {
    if (moving) throw new ApiError(400, 'Cannot move entries across workspaces')
    throw new ApiError(404, 'Folder not found')
  }
  return { accessLevel, role }
}

type StoredEntry = {
  id: string
  workspaceId: string
  parentFolderId: string | null
  name: string
  updatedAt: string
  deletedAt: string | null
}

export async function restoreParent(
  tx: DbQuery,
  userId: string,
  kind: 'note' | 'folder' | 'file',
  entry: StoredEntry,
) {
  const { workspaceId, parentFolderId } = entry
  if (!parentFolderId) return null

  const parent = await tx.query.folders.findFirst({
    where: and(eq(folders.workspaceId, workspaceId), eq(folders.id, parentFolderId), isNull(folders.deletedAt)),
    columns: { id: true },
  })
  if (parent) return parent.id

  // Moving to root must not strand a guest whose access comes from the parent.
  const member = await tx.query.members.findFirst({
    where: and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)),
    columns: { userId: true },
  })
  if (member) return null
  if (kind !== 'file') {
    const direct = await tx.query.shares.findFirst({
      where: and(
        eq(shares.workspaceId, workspaceId), eq(shares.resourceType, kind), eq(shares.resourceId, entry.id),
        eq(shares.granteeType, 'user'), eq(shares.granteeId, userId), eq(shares.accessLevel, 'full_access'),
      ),
      columns: { resourceId: true },
    })
    if (direct) return null
  }
  throw new ApiError(409, 'Restore the parent folder first.')
}

export function buildFolderPathMap(folderRows: Array<{ id: string; name: string; parentFolderId: string | null }>) {
  const byId = new Map(folderRows.map((folder) => [folder.id, folder]))
  const pathById = new Map<string, string>()

  function pathFor(folderId: string | null): string {
    if (!folderId) {
      return ''
    }

    const cached = pathById.get(folderId)
    if (cached !== undefined) {
      return cached
    }

    const folder = byId.get(folderId)
    if (!folder) {
      return ''
    }

    const parentPath = pathFor(folder.parentFolderId)
    const path = parentPath ? `${parentPath} / ${folder.name}` : folder.name
    pathById.set(folderId, path)
    return path
  }

  for (const folder of folderRows) {
    pathFor(folder.id)
  }

  return pathById
}

function clearTreeVisits(tx: Parameters<typeof run>[0], workspaceId: string, tree: SQL) {
  return run(tx, sql`
    ${tree}
    delete from ${visits} where workspace_id = ${workspaceId} and (
      (resource_type = 'folder' and resource_id in (select id from folder_tree))
      or (resource_type = 'note' and resource_id in (
        select id from ${notes} where workspace_id = ${workspaceId}
          and parent_folder_id in (select id from folder_tree)
      ))
    )
  `)
}

export async function hardDeleteFolderTree(workspaceId: string, folderId: string, removedAt: string, userId?: string) {
  const tree = folderTree(workspaceId, folderId, removedAt)
  const fileRows = await db.transaction(async tx => {
    const trashed = await tx.query.folders.findFirst({
      where: and(eq(folders.workspaceId, workspaceId), eq(folders.id, folderId), eq(folders.deletedAt, removedAt)),
      columns: { id: true },
    })
    if (!trashed) return null
    if (userId) await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin'], tx)

    const rows = await tx.select({ key: files.storageKey }).from(files).where(sql`
      workspace_id = ${workspaceId} and deleted_at is not null
      and parent_folder_id in (${tree} select id from folder_tree)
    `)
    await clearTreeVisits(tx, workspaceId, tree)
    for (const table of [files, notes]) {
      await run(tx, sql`
        ${tree}
        delete from ${table} where workspace_id = ${workspaceId} and deleted_at is not null
          and parent_folder_id in (select id from folder_tree)
      `)
    }
    await run(tx, sql`
      ${tree}
      delete from ${folders} where workspace_id = ${workspaceId} and id in (select id from folder_tree)
    `)
    return rows
  })
  if (!fileRows) return false
  await releaseFileObjects(fileRows.map(row => row.key))
  return true
}

export async function trashFolderTree(folder: StoredEntry, deletedBy: string) {
  const { workspaceId, id } = folder
  const noteIds = await listFolderNoteIds(workspaceId, id)
  await checkpointCollabNotes(workspaceId, noteIds, { closeEditors: true })
  const saved = new Set(noteIds)
  const deletedAt = new Date().toISOString()
  const tree = folderTree(workspaceId, id)
  const publish = await db.transaction(async tx => {
    await requireFolderAccess(deletedBy, id, 'full_access', { reader: tx, expected: folder })
    const targets = await listFolderTargets(workspaceId, id, tx)
    if (targets.noteIds.some(noteId => !saved.has(noteId))) {
      throw new ApiError(409, 'Folder contents changed. Retry the move to Trash.')
    }
    const notify = await removeEntryRefs(tx, workspaceId, targets)
    await clearTreeVisits(tx, workspaceId, tree)
    await run(tx, sql`
      ${tree}
      update ${notes}
      set deleted_at = ${deletedAt}, deleted_by = ${deletedBy}, updated_at = ${deletedAt}
      where workspace_id = ${workspaceId} and deleted_at is null
        and parent_folder_id in (select id from folder_tree)
    `)
    await run(tx, sql`
      ${tree}
      update ${files}
      set deleted_at = ${deletedAt},
          state = case state when 'ready' then 'deleted' when 'uploading' then 'failed' else state end,
          updated_at = ${deletedAt}
      where workspace_id = ${workspaceId} and deleted_at is null
        and parent_folder_id in (select id from folder_tree)
    `)
    await run(tx, sql`
      ${tree}
      update ${folders}
      set deleted_at = ${deletedAt}, deleted_by = ${deletedBy}, updated_at = ${deletedAt}
      where workspace_id = ${workspaceId} and id in (select id from folder_tree)
    `)
    return notify
  })
  publish()
}
