import { inList } from '@/db/lists'
import { and, eq, getTableColumns, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { folders, members, notes, noteStates, shares, workspaces } from '@/db/app-schema'
import {
  hasRequiredAccess,
  isAccessLevel,
  maxAccess,
  type AccessLevel,
} from '@/lib/workspace/access'
import { assertWorkspaceActive } from '@/server/admin/service'
import { ApiError } from '@/server/api-error'

export type WorkspaceRole = 'owner' | 'admin' | 'member'
export type { AccessLevel } from '@/lib/workspace/access'
export type ResourceType = 'note' | 'folder'
export type ResourcePermissions = {
  canFavorite: boolean
  canComment: boolean
  canEditContent: boolean
  canRename: boolean
  canCreateChildren: boolean
  canDuplicate: boolean
  canMove: boolean
  canDelete: boolean
  canShare: boolean
  canLock: boolean
}

type Membership = {
  role: WorkspaceRole
  workspace: typeof workspaces.$inferSelect
}

type ShareGranteeType = 'user' | 'public'
const PUBLIC_GRANTEE_ID = '*'

export function normalizeWorkspaceRole(role: string): WorkspaceRole {
  if (role === 'owner' || role === 'admin' || role === 'member') {
    return role
  }

  throw new ApiError(400, 'Invalid role')
}

export function normalizeAccessLevel(accessLevel: string): AccessLevel {
  if (isAccessLevel(accessLevel)) {
    return accessLevel
  }

  throw new ApiError(400, 'Invalid access level')
}

export function canManageWorkspace(role: WorkspaceRole) {
  return role === 'owner' || role === 'admin'
}

export { hasRequiredAccess, maxAccess }

export function permissionsForAccessLevel(
  resourceType: ResourceType | 'file',
  accessLevel: AccessLevel,
  overrides: Partial<Pick<ResourcePermissions, 'canDuplicate'>> = {},
): ResourcePermissions {
  const canEdit = hasRequiredAccess(accessLevel, 'edit')
  const canComment = hasRequiredAccess(accessLevel, 'comment')
  const hasFullAccess = hasRequiredAccess(accessLevel, 'full_access')

  return {
    canFavorite: true,
    canComment,
    canEditContent: resourceType === 'note' && canEdit,
    canRename: canEdit,
    canCreateChildren: resourceType === 'folder' && canEdit,
    canDuplicate: overrides.canDuplicate ?? (resourceType === 'note' && canEdit),
    canMove: hasFullAccess,
    canDelete: hasFullAccess,
    canShare: hasFullAccess,
    canLock: resourceType === 'note' && canEdit,
  }
}

type AccessReader = Pick<typeof db, 'select'>

export async function getWorkspaceMembership(
  userId: string, workspaceId: string, reader: AccessReader = db,
): Promise<Membership | null> {
  const row = await reader
    .select({
      role: members.role,
      workspace: workspaces,
    })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .limit(1)

  if (!row[0]) {
    return null
  }

  assertWorkspaceActive(row[0].workspace)
  return {
    role: normalizeWorkspaceRole(row[0].role),
    workspace: row[0].workspace,
  }
}

export async function requireWorkspaceMembership(
  userId: string, workspaceId: string, reader: AccessReader = db,
) {
  const membership = await getWorkspaceMembership(userId, workspaceId, reader)

  if (!membership) {
    throw new ApiError(404, 'Workspace not found')
  }

  return membership
}

export async function requireWorkspaceRole(
  userId: string,
  workspaceId: string,
  allowedRoles: Array<WorkspaceRole>,
  reader: AccessReader = db,
) {
  const membership = await requireWorkspaceMembership(userId, workspaceId, reader)

  if (!allowedRoles.includes(membership.role)) {
    throw new ApiError(403, 'Forbidden')
  }

  return membership
}

type StoredEntry = Pick<typeof notes.$inferSelect, 'id' | 'name' | 'workspaceId' | 'parentFolderId' | 'updatedAt' | 'deletedAt'>

function assertUnchanged(expected: StoredEntry, current?: StoredEntry) {
  if (!current || expected.id !== current.id || expected.workspaceId !== current.workspaceId ||
    expected.name !== current.name || expected.updatedAt !== current.updatedAt ||
    expected.parentFolderId !== current.parentFolderId || expected.deletedAt !== current.deletedAt) {
    throw new ApiError(409, 'Entry changed. Refresh and try again.')
  }
}

type ResourceAccessOptions = {
  expected?: StoredEntry
  reader?: AccessReader
  excludePublic?: boolean
  includeDeleted?: boolean
}

const allNoteColumns = getTableColumns(notes)
const { content: _content, ...noteFields } = allNoteColumns

export async function requireNoteAccess(
  userId: string, noteId: string, level: AccessLevel = 'view', options: ResourceAccessOptions = {},
) {
  const [row] = await noteAccessQuery(userId, noteId, options, allNoteColumns)
  return authorizeNote(userId, row, level, options)
}

export async function requireNotePermission(
  userId: string, noteId: string, level: AccessLevel = 'view', options: ResourceAccessOptions = {},
) {
  const [row] = await noteAccessQuery(userId, noteId, options, noteFields)
  return authorizeNote(userId, row, level, options)
}

// A collaboration open needs the checkpoint, never the Markdown projection.
// Read it with the permission row without adding a blob to other checks.
export async function requireNoteCheckpoint(userId: string, noteId: string) {
  const [row] = await noteAccessQuery(userId, noteId, {}, { ...noteFields, checkpoint: noteStates.ydoc })
    .leftJoin(noteStates, eq(notes.id, noteStates.noteId))
  return authorizeNote(userId, row, 'view', {})
}

function noteAccessQuery<Fields extends typeof noteFields>(
  userId: string, noteId: string, options: ResourceAccessOptions, fields: Fields,
) {
  const reader = options.reader ?? db
  return reader.select({ note: fields, workspace: workspaces, role: members.role })
    .from(notes)
    .innerJoin(workspaces, eq(workspaces.id, notes.workspaceId))
    .leftJoin(members, and(eq(members.workspaceId, notes.workspaceId), eq(members.userId, userId)))
    .where(and(eq(notes.id, noteId), options.includeDeleted ? undefined : sql`${notes.deletedAt} is null`))
    .limit(1)
}

async function authorizeNote<Note extends StoredEntry>(
  userId: string, row: { note: Note; workspace: typeof workspaces.$inferSelect; role: string | null } | undefined,
  level: AccessLevel, options: ResourceAccessOptions,
) {
  if (options.expected) assertUnchanged(options.expected, row?.note)
  if (!row) throw new ApiError(404, 'Note not found')
  const { note } = row
  const access = await authorize(userId, 'note', note.id, note.parentFolderId, row, level, options)
  return { note, ...access }
}

export async function requireFolderAccess(
  userId: string, folderId: string, level: AccessLevel = 'view', options: ResourceAccessOptions = {},
) {
  const reader = options.reader ?? db
  const [row] = await reader.select({ folder: folders, workspace: workspaces, role: members.role })
    .from(folders)
    .innerJoin(workspaces, eq(workspaces.id, folders.workspaceId))
    .leftJoin(members, and(eq(members.workspaceId, folders.workspaceId), eq(members.userId, userId)))
    .where(and(eq(folders.id, folderId), options.includeDeleted ? undefined : sql`${folders.deletedAt} is null`))
    .limit(1)
  if (options.expected) assertUnchanged(options.expected, row?.folder)
  if (!row) throw new ApiError(404, 'Folder not found')
  const { workspace, role, accessLevel } = await authorize(userId, 'folder', folderId, row.folder.parentFolderId, row, level, options)
  return { folder: row.folder, workspace, role, accessLevel }
}

export async function requireShareAccess(
  userId: string,
  workspaceId: string,
  resourceType: ResourceType,
  resourceId: string,
  reader: AccessReader = db,
) {
  const target = resourceType === 'note'
    ? await requireNotePermission(userId, resourceId, 'full_access', { reader })
    : await requireFolderAccess(userId, resourceId, 'full_access', { reader })
  if (target.workspace.id !== workspaceId) {
    throw new ApiError(404, resourceType === 'note' ? 'Note not found' : 'Folder not found')
  }
  return {
    workspaceId,
    workspace: target.workspace,
    resourceName: 'note' in target ? target.note.name : target.folder.name,
  }
}

async function authorize(
  userId: string, resourceType: ResourceType, resourceId: string, parentId: string | null,
  target: { workspace: typeof workspaces.$inferSelect; role: string | null },
  minimum: AccessLevel, options: ResourceAccessOptions,
) {
  const { workspace } = target
  assertWorkspaceActive(workspace)
  const role = target.role === null ? null : normalizeWorkspaceRole(target.role)
  const accessLevel = role ? 'full_access' : await resolveAccessLevel({
    excludePublic: options.excludePublic, userId, workspaceId: workspace.id, resourceType, resourceId,
    folderIds: await listFolderAncestors(workspace.id, parentId, options),
  }, options.reader)

  if (!accessLevel || !hasRequiredAccess(accessLevel, minimum)) {
    throw new ApiError(404, resourceType === 'note' ? 'Note not found' : 'Folder not found')
  }
  return { workspace, role, accessLevel }
}

async function resolveAccessLevel(input: {
  excludePublic?: boolean
  userId: string
  workspaceId: string
  resourceType: ResourceType
  resourceId: string
  folderIds: string[]
}, reader: AccessReader = db): Promise<AccessLevel | null> {
  let best: AccessLevel | null = null

  const userShareConditions = and(
    eq(shares.granteeType, 'user' satisfies ShareGranteeType),
    eq(shares.granteeId, input.userId),
  )

  const publicShareConditions = and(
    eq(shares.granteeType, 'public' satisfies ShareGranteeType),
    eq(shares.granteeId, PUBLIC_GRANTEE_ID),
  )

  const resourceConditions = [
    and(eq(shares.resourceType, input.resourceType), eq(shares.resourceId, input.resourceId)),
  ]

  if (input.folderIds.length > 0) {
    resourceConditions.push(
      and(
        eq(shares.resourceType, 'folder'),
        inList(shares.resourceId, input.folderIds),
      ),
    )
  }

  const rows = await reader
    .select({ accessLevel: shares.accessLevel })
    .from(shares)
    .where(
      and(
        eq(shares.workspaceId, input.workspaceId),
        input.excludePublic ? userShareConditions : or(userShareConditions, publicShareConditions),
        or(...resourceConditions),
      ),
    )

  for (const row of rows) {
    best = maxAccess(best, normalizeAccessLevel(row.accessLevel))
  }

  return best
}

export async function listFolderAncestors(
  workspaceId: string,
  folderId: string | null,
  options: ResourceAccessOptions,
): Promise<string[]> {
  if (!folderId) {
    return []
  }

  const reader = options.reader ?? db
  const result = await reader.select({ id: sql<string>`ancestor.id` }).from(sql`(
    with recursive folder_ancestors as (
      select id, parent_folder_id
      from ${folders}
      where workspace_id = ${workspaceId}
        and id = ${folderId}
        ${options.includeDeleted ? sql`` : sql`and deleted_at is null`}
      union
      select parent.id, parent.parent_folder_id
      from ${folders} parent
      inner join folder_ancestors on parent.id = folder_ancestors.parent_folder_id
      where parent.workspace_id = ${workspaceId}
        ${options.includeDeleted ? sql`` : sql`and parent.deleted_at is null`}
    )
    select id
    from folder_ancestors
  ) ancestor`)

  return result.map((row) => row.id)
}
