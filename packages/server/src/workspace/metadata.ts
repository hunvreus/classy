import { and, eq } from 'drizzle-orm'

import { db } from '@/db'
import { favorites, files, folders, notes } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import {
  canManageWorkspace,
  getWorkspaceMembership,
  hasRequiredAccess,
  permissionsForAccessLevel,
  requireFolderAccess,
  type AccessLevel,
  type ResourcePermissions,
  type ResourceType,
  type WorkspaceRole,
} from '@/server/workspace/permissions'

export type NoteMetadata = Omit<typeof notes.$inferSelect, 'content'> & {
  favorite: boolean
  permissions: ResourcePermissions
}

export type FileMetadata = Omit<typeof files.$inferSelect, 'storageKey'> & {
  favorite: boolean
  permissions: ResourcePermissions
}

type FavoriteResourceType = ResourceType | 'file'

export const noteMetadataColumns = {
  id: true,
  workspaceId: true,
  name: true,
  locked: true,
  parentFolderId: true,
  deletedAt: true,
  deletedBy: true,
  createdAt: true,
  updatedAt: true,
} as const

type NoteRowWithOptionalContent = Omit<typeof notes.$inferSelect, 'content'> & { content?: string }

export function permissionsForMembership(role: WorkspaceRole) {
  return {
    membershipRole: role,
    canCreateRootEntries: true,
    canManageWorkspace: canManageWorkspace(role),
    canUseTrash: true,
  }
}

export function assertResourceWorkspace(resourceWorkspaceId: string, expectedWorkspaceId: string, message: string) {
  if (resourceWorkspaceId !== expectedWorkspaceId) {
    throw new ApiError(404, message)
  }
}

export function applyNoteMetadata<NoteRow extends NoteRowWithOptionalContent>(
  favoriteIds: ReadonlySet<string>,
  rows: Array<NoteRow>,
  getAccessLevel: (row: NoteRow) => AccessLevel | null,
  canDuplicate: (row: NoteRow, accessLevel: AccessLevel) => boolean = (_row, accessLevel) =>
    hasRequiredAccess(accessLevel, 'edit'),
) {
  return rows.map((row) => {
    const accessLevel = getAccessLevel(row) ?? 'view'
    const { content: _content, ...metadata } = row
    return {
      ...metadata,
      favorite: favoriteIds.has(row.id),
      permissions: permissionsForAccessLevel('note', accessLevel, {
        canDuplicate: canDuplicate(row, accessLevel),
      }),
    }
  })
}

export function applyFolderMetadata<FolderRow extends typeof folders.$inferSelect>(
  favoriteIds: ReadonlySet<string>,
  rows: Array<FolderRow>,
  getAccessLevel: (row: FolderRow) => AccessLevel | null,
) {
  return rows.map((row) => {
    const accessLevel = getAccessLevel(row) ?? 'view'
    return {
      ...row,
      favorite: favoriteIds.has(row.id),
      permissions: permissionsForAccessLevel('folder', accessLevel),
    }
  })
}

export function applyFileMetadata<FileRow extends typeof files.$inferSelect>(
  favoriteIds: ReadonlySet<string>,
  rows: Array<FileRow>,
  getAccessLevel: (row: FileRow) => AccessLevel | null,
) {
  return rows.map((row) => {
    const accessLevel = getAccessLevel(row) ?? 'view'
    const { storageKey: _storageKey, ...metadata } = row
    return {
      ...metadata,
      favorite: favoriteIds.has(row.id),
      permissions: permissionsForAccessLevel('file', accessLevel),
    }
  })
}

export async function withNoteMetadata(userId: string, note: typeof notes.$inferSelect, accessLevel: AccessLevel, role?: WorkspaceRole | null) {
  const [favorite, parent] = await Promise.all([
    isResourceFavorited(userId, 'note', note.id),
    noteParentForUser(userId, note, role),
  ])
  return {
    ...note,
    parentFolderId: parent.id,
    favorite,
    permissions: permissionsForAccessLevel('note', accessLevel, {
      canDuplicate: parent.editable && hasRequiredAccess(accessLevel, 'edit'),
    }),
  }
}

// A direct note share grants no access to the parent. Check it separately,
// including for a trashed note that is absent from the active workspace tree.
async function noteParentForUser(userId: string, note: typeof notes.$inferSelect, role?: WorkspaceRole | null) {
  const { workspaceId, parentFolderId } = note
  const member = role === undefined ? await getWorkspaceMembership(userId, workspaceId) : role
  if (member) return { id: parentFolderId, editable: true }
  if (parentFolderId) {
    try {
      const { folder, accessLevel } = await requireFolderAccess(userId, parentFolderId, 'view', {
        includeDeleted: Boolean(note.deletedAt),
      })
      if (folder.workspaceId === workspaceId) {
        return { id: folder.id, editable: !folder.deletedAt && hasRequiredAccess(accessLevel, 'edit') }
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error
    }
  }
  return { id: null, editable: false }
}

export async function withFolderMetadata<FolderRow extends typeof folders.$inferSelect>(
  userId: string,
  folder: FolderRow,
  accessLevel: AccessLevel,
) {
  return {
    ...folder,
    favorite: await isResourceFavorited(userId, 'folder', folder.id),
    permissions: permissionsForAccessLevel('folder', accessLevel),
  }
}

export async function withFileMetadata<FileRow extends typeof files.$inferSelect>(
  userId: string,
  file: FileRow,
  accessLevel: AccessLevel,
) {
  return withFileMetadataForViewer(userId, file, accessLevel)
}

export async function withFileMetadataForViewer<FileRow extends typeof files.$inferSelect>(
  userId: string | null,
  file: FileRow,
  accessLevel: AccessLevel,
) {
  const { storageKey: _storageKey, ...metadata } = file
  return {
    ...metadata,
    // Agent viewers do not have user favorites; avoid querying favorites with an agent id.
    favorite: userId ? await isResourceFavorited(userId, 'file', file.id) : false,
    permissions: permissionsForAccessLevel('file', accessLevel),
  }
}

export async function setResourceFavorite(
  userId: string,
  workspaceId: string,
  resourceType: FavoriteResourceType,
  resourceId: string,
  favorite: boolean,
) {
  if (!favorite) {
    await db
      .delete(favorites)
      .where(and(
        eq(favorites.userId, userId),
        eq(favorites.resourceType, resourceType),
        eq(favorites.resourceId, resourceId),
      ))
    return
  }

  await db
    .insert(favorites)
    .values({
      userId,
      workspaceId,
      resourceType,
      resourceId,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing({
      target: [
        favorites.userId,
        favorites.resourceType,
        favorites.resourceId,
      ],
    })
}

export async function workspaceFavorites(userId: string, workspaceId: string) {
  const ids = { note: new Set<string>(), folder: new Set<string>(), file: new Set<string>() }
  const rows = await db.select({ type: favorites.resourceType, id: favorites.resourceId })
    .from(favorites).where(and(eq(favorites.userId, userId), eq(favorites.workspaceId, workspaceId)))
  for (const { type, id } of rows) {
    if (type === 'note' || type === 'folder' || type === 'file') ids[type].add(id)
  }
  return ids
}

async function isResourceFavorited(userId: string, resourceType: FavoriteResourceType, resourceId: string) {
  const favorite = await db.query.favorites.findFirst({
    where: and(
      eq(favorites.userId, userId),
      eq(favorites.resourceType, resourceType),
      eq(favorites.resourceId, resourceId),
    ),
    columns: { resourceId: true },
  })

  return Boolean(favorite)
}
