import { db } from '@/db'
import { invalidateCollabResourceAccess } from '@/server/collab/invalidation'
import { run } from '@/db/operations'
import { eq, sql } from 'drizzle-orm'

import { files, folders, notes } from '@/db/app-schema'
import { availableEntryName } from './names'
import { folderChain } from './path'
import { actingUserRef as userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { retryUniqueName, runUniqueMutation } from '@/server/db-errors'
import { queueRename } from '@/server/refs/queue'
import { runPendingRename } from '@/server/refs/rename'
import { restoreFolderRefs } from '@/server/refs/service'
import {
  requireEntryParent,
  insertFolder,
  restoreParent,
  hardDeleteFolderTree,
  trashFolderTree,
} from '@/server/workspace/entry'
import {
  assertResourceWorkspace,
  setResourceFavorite,
  withFolderMetadata,
} from '@/server/workspace/metadata'
import {
  canManageWorkspace,
  permissionsForAccessLevel,
  requireFolderAccess,
} from '@/server/workspace/permissions'

export async function createFolderForUser(userId: string, parentFolderId: string | null, workspaceId: string) {
  const { folder, accessLevel } = await retryUniqueName(() => db.transaction(async tx => {
    const { accessLevel } = await requireEntryParent(tx, userId, workspaceId, parentFolderId)
    return { folder: await insertFolder(tx, workspaceId, parentFolderId), accessLevel }
  }))
  return withFolderMetadata(userId, folder, accessLevel)
}

export function renameFolderForUser(userId: string, folderId: string, nextName: string, workspaceId: string) {
  return changeFolder(userId, workspaceId, folderId, { name: nextName })
}

export function moveFolderForUser(
  userId: string, folderId: string, parentFolderId: string | null, workspaceId: string,
) {
  return changeFolder(userId, workspaceId, folderId, { parentFolderId })
}

async function changeFolder(
  userId: string, workspaceId: string, folderId: string, change: { name: string } | { parentFolderId: string | null },
) {
  const { moved, changed, after, role, accessLevel } = await retryUniqueName(() => db.transaction(async tx => {
    const moving = 'parentFolderId' in change
    const { folder, role, accessLevel } = await requireFolderAccess(userId, folderId, moving ? 'full_access' : 'edit', { reader: tx })
    assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')
    const parentFolderId = moving ? change.parentFolderId : folder.parentFolderId
    if (moving) {
      if (parentFolderId === folderId) throw new ApiError(400, 'Cannot move a folder into itself')
      await requireEntryParent(tx, userId, workspaceId, parentFolderId, true)
      const chain = await folderChain(workspaceId, parentFolderId, tx)
      if (chain.some(parent => parent.id === folderId)) {
        throw new ApiError(400, 'Cannot move a folder into one of its children')
      }
    }
    const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'folder', moving ? folder.name : change.name, folderId)
    const updatedAt = new Date().toISOString()
    await tx.update(folders).set({ name, parentFolderId, updatedAt }).where(eq(folders.id, folderId))
    await updateFilePaths(tx, workspaceId, folderId, updatedAt)
    const moved = folder.parentFolderId !== parentFolderId
    const changed = moved || folder.name !== name
    if (changed) await queueRename(tx, { workspaceId, folderId, actor: userActorRef(userId) })
    return { moved, changed, after: { ...folder, name, parentFolderId, updatedAt }, role, accessLevel }
  }))
  if (moved) await invalidateCollabResourceAccess({ workspaceId, resourceType: 'folder', resourceId: folderId })
  if (changed) await runPendingRename('folder', folderId)
  const level = moved && !role ? (await requireFolderAccess(userId, folderId)).accessLevel : accessLevel
  return withFolderMetadata(userId, after, level)
}

// Derive the ancestry in the write batch so SQLite and D1 see the new
// parent and name. Restoring must assign the path in the same UPDATE that
// makes the file visible to the active-path unique index.
async function updateFilePaths(
  tx: Parameters<typeof run>[0], workspaceId: string, folderId: string, updatedAt: string, removedAt?: string,
) {
  const restore = removedAt ? sql`deleted_at = null, state = case when state = 'deleted' then 'ready' else state end,` : sql``
  await run(tx, sql`
    with recursive ancestors(parent_id, path) as (
      select parent_folder_id, name from ${folders} where id = ${folderId} and workspace_id = ${workspaceId}
      union all
      select p.parent_folder_id, p.name || '/' || a.path
      from ${folders} p join ancestors a on p.id = a.parent_id
      where p.workspace_id = ${workspaceId}
    ), paths(id, path) as (
      select ${folderId}, path from ancestors where parent_id is null
      union all
      select f.id, p.path || '/' || f.name
      from ${folders} f join paths p on f.parent_folder_id = p.id
      where f.workspace_id = ${workspaceId} and f.deleted_at is null
    )
    update ${files}
    set ${restore}
        path = (select p.path from paths p where p.id = ${files.parentFolderId}) || '/' || name,
        updated_at = ${updatedAt}
    where workspace_id = ${workspaceId} and parent_folder_id in (select id from paths)
      and ${removedAt ? sql`deleted_at = ${removedAt}` : sql`deleted_at is null`}
  `)
}

export async function deleteFolderForUser(userId: string, folderId: string, workspaceId: string) {
  const { folder } = await requireFolderAccess(userId, folderId, 'full_access')
  assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')
  await trashFolderTree(folder, userId)
  await invalidateCollabResourceAccess({ workspaceId, resourceType: 'folder', resourceId: folderId })
}

export async function restoreFolderForUser(userId: string, folderId: string, workspaceId: string) {
  const { folder } = await requireFolderAccess(userId, folderId, 'full_access', { includeDeleted: true })
  assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')

  if (!folder.deletedAt) {
    return withFolderMetadata(userId, folder, 'full_access')
  }

  const removedAt = folder.deletedAt
  const updatedAt = new Date().toISOString()
  const { parentFolderId, name } = await runUniqueMutation(() => db.transaction(async tx => {
    await requireFolderAccess(userId, folder.id, 'full_access', { includeDeleted: true, reader: tx, expected: folder })
    const parentFolderId = await restoreParent(tx, userId, 'folder', folder)
    const name = await availableEntryName(tx, { workspaceId, parentFolderId }, 'folder', folder.name, folder.id)
    await tx.update(folders)
      .set({ parentFolderId, name, deletedAt: null, deletedBy: null, updatedAt })
      .where(eq(folders.id, folder.id))

    // Only children removed by this trash operation belong to the restore.
    const removedTree = sql`
      with recursive folder_tree(id) as (
        select ${folder.id}
        union all
        select child.id
        from ${folders} child
        join folder_tree on child.parent_folder_id = folder_tree.id
        where child.workspace_id = ${workspaceId} and child.deleted_at = ${removedAt}
      )
    `
    await run(tx, sql`
      ${removedTree}
      update ${notes}
      set deleted_at = null, deleted_by = null, updated_at = ${updatedAt}
      where workspace_id = ${workspaceId} and deleted_at = ${removedAt}
        and parent_folder_id in (select id from folder_tree)
    `)
    await run(tx, sql`
      ${removedTree}
      update ${folders}
      set deleted_at = null, deleted_by = null, updated_at = ${updatedAt}
      where workspace_id = ${workspaceId} and deleted_at = ${removedAt}
        and id in (select id from folder_tree)
    `)
    await updateFilePaths(tx, workspaceId, folder.id, updatedAt, removedAt)
    return { parentFolderId, name }
  }))
  await restoreFolderRefs(userActorRef(userId), folder.workspaceId, folder.id)

  return withFolderMetadata(userId, {
    ...folder,
    parentFolderId,
    name,
    deletedAt: null,
    deletedBy: null,
    updatedAt,
  }, 'full_access')
}

export async function updateFolderFavoriteForUser(
  userId: string,
  folderId: string,
  favorite: boolean,
  workspaceId: string,
) {
  const { folder, accessLevel } = await requireFolderAccess(userId, folderId, 'view')
  assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')
  await setResourceFavorite(userId, folder.workspaceId, 'folder', folder.id, favorite)
  return { ...folder, favorite, permissions: permissionsForAccessLevel('folder', accessLevel) }
}

export async function permanentlyDeleteFolderForUser(userId: string, folderId: string, workspaceId: string) {
  const { folder, role } = await requireFolderAccess(userId, folderId, 'full_access', { includeDeleted: true })

  if (!folder.deletedAt) {
    throw new ApiError(404, 'Folder not found')
  }
  assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')

  if (!role || !canManageWorkspace(role)) {
    throw new ApiError(403, 'Forbidden')
  }

  if (!await hardDeleteFolderTree(folder.workspaceId, folder.id, folder.deletedAt, userId)) {
    throw new ApiError(409, 'Folder changed. Refresh and try again.')
  }
}
