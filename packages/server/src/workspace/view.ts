import { inList } from '@/db/lists'
import { selectRows } from '@/db/operations'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import type { DefaultLanding } from '@classy/contracts/navigation'

import { db } from '@/db'
import { files, folders, members, notes, shares, workspaces } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { workspaceAddress, workspaceAt } from './address'
import { assertWorkspaceActive } from '@/server/admin/service'
import { buildSharedWorkspaceTree, canDuplicateSharedNote, resolveSharedResourceAccess } from '@/server/workspace/shared-view'
import {
  applyFolderMetadata,
  applyFileMetadata,
  applyNoteMetadata,
  type FileMetadata,
  noteMetadataColumns,
  permissionsForMembership,
  workspaceFavorites,
  type NoteMetadata,
} from '@/server/workspace/metadata'
import { getWorkspaceForUser, listWorkspacesForUser } from '@/server/workspace/service'
import {
  getWorkspaceMembership,
  normalizeAccessLevel,
  type ResourcePermissions,
  type WorkspaceRole,
} from '@/server/workspace/permissions'
import {
  lastVisit,
  listWorkspaceVisits,
  type VisitRow,
} from '@/server/workspace/visit'

export type WorkspaceRoute = {
  href: string
  workspace: typeof workspaces.$inferSelect
}

export type WorkspaceView = {
  workspace: typeof workspaces.$inferSelect
  permissions: {
    membershipRole: WorkspaceRole | null
    canCreateRootEntries: boolean
    canManageWorkspace: boolean
    canUseTrash: boolean
  }
  folders: Array<typeof folders.$inferSelect & { favorite: boolean; permissions: ResourcePermissions }>
  files: Array<FileMetadata>
  notes: Array<NoteMetadata>
}

export async function getWorkspaceView(userId: string, workspaceId?: string | null): Promise<WorkspaceView> {
  const id = workspaceId || (await getWorkspaceForUser(userId)).id
  const membership = await getWorkspaceMembership(userId, id)
  if (membership) return memberWorkspaceView(userId, membership.workspace, membership.role)
  if (!workspaceId) throw new ApiError(404, 'Workspace not found')
  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, id) })
  if (!workspace) throw new ApiError(404, 'Workspace not found')
  return getSharedWorkspaceViewForWorkspace(userId, workspace)
}

export async function getWorkspaceEntries(userId: string, workspaceId: string) {
  const view = await getWorkspaceView(userId, workspaceId)
  return {
    files: view.files,
    folders: view.folders,
    notes: view.notes,
  }
}

// Full-access guests can still reach a shared item in Trash. The share
// itself can outlive a permanent deletion, so require a matching target.
function visibleShareTarget() {
  return or(
    and(eq(shares.resourceType, 'note'), sql`exists (
      select 1 from ${notes} where ${notes.id} = ${shares.resourceId}
        and ${notes.workspaceId} = ${shares.workspaceId}
        and (${notes.deletedAt} is null or ${shares.accessLevel} = 'full_access')
    )`),
    and(eq(shares.resourceType, 'folder'), sql`exists (
      select 1 from ${folders} where ${folders.id} = ${shares.resourceId}
        and ${folders.workspaceId} = ${shares.workspaceId}
        and (${folders.deletedAt} is null or ${shares.accessLevel} = 'full_access')
    )`),
  )
}

function listWorkspaceShares(userId: string, workspaceId: string) {
  return db.select({
    resourceType: shares.resourceType, resourceId: shares.resourceId, accessLevel: shares.accessLevel,
  }).from(shares).where(and(
    eq(shares.workspaceId, workspaceId),
    or(
      and(eq(shares.granteeType, 'user'), eq(shares.granteeId, userId)),
      and(eq(shares.granteeType, 'public'), eq(shares.granteeId, '*')),
    ),
    visibleShareTarget(),
  ))
}

export async function getWorkspaceMetadata(userId: string, workspaceId: string) {
  const membership = await getWorkspaceMembership(userId, workspaceId)
  if (membership) {
    return {
      workspace: publicWorkspace(membership.workspace),
      permissions: permissionsForMembership(membership.role),
    }
  }

  const [workspace, sharedRows] = await Promise.all([
    db.query.workspaces.findFirst({
      where: eq(workspaces.id, workspaceId),
    }),
    listWorkspaceShares(userId, workspaceId),
  ])

  if (!workspace || sharedRows.length === 0) {
    throw new ApiError(404, 'Workspace not found')
  }
  assertWorkspaceActive(workspace)

  const canUseTrash = sharedRows.some((row) => normalizeAccessLevel(row.accessLevel) === 'full_access')
  return {
    workspace: publicWorkspace(workspace),
    permissions: {
      membershipRole: null,
      canCreateRootEntries: false,
      canManageWorkspace: false,
      canUseTrash,
    },
  }
}

export async function getDefaultWorkspaceRouteForUser(userId: string): Promise<DefaultLanding> {
  const recent = await lastVisit(userId)
  if (recent && !recent.suspendedAt) {
    const { visit, handle, member } = recent
    const href = visitHref(handle, visit)
    // A visit alone proves no access. Guests still go through the share check.
    return member ? { href, target: { id: visit.workspaceId, handle } } : { href }
  }

  const { id, handle } = await getWorkspaceForUser(userId)
  return { href: `/${handle}`, target: { id, handle } }
}

export async function getWorkspaceLandingRouteForUser(userId: string, workspaceHandle: string): Promise<WorkspaceRoute | null> {
  const workspace = await resolveWorkspaceHandleForUser(userId, workspaceHandle)
  const [visit] = await listWorkspaceVisits(userId, workspace.id, 1)
  if (!visit || visit.resourceType === 'workspace') return null
  return { href: visitHref(workspace.handle, visit), workspace }
}

export async function getWorkspaceLandingRouteForWorkspaceId(userId: string, workspaceId: string): Promise<WorkspaceRoute | null> {
  return getWorkspaceLandingRouteForUser(userId, workspaceAddress(workspaceId))
}

export async function resolveWorkspaceHandleForUser(userId: string, workspaceHandle: string) {
  const [row] = await db.select({ workspace: workspaces, member: members.userId })
    .from(workspaces)
    .leftJoin(members, and(eq(members.workspaceId, workspaces.id), eq(members.userId, userId)))
    .where(workspaceAt(workspaceHandle))
    .limit(1)
  if (!row) throw new ApiError(404, 'Workspace not found')
  const { workspace, member } = row
  assertWorkspaceActive(workspace)

  if (member) return workspace

  const sharedRows = await listWorkspaceShares(userId, workspace.id).limit(1)
  if (!sharedRows.length) {
    throw new ApiError(404, 'Workspace not found')
  }

  return workspace
}

async function memberWorkspaceView(userId: string, workspace: typeof workspaces.$inferSelect, role: WorkspaceRole): Promise<WorkspaceView> {
  const [workspaceFolders, workspaceFiles, workspaceNotes, favorites] = await Promise.all([
    db.query.folders.findMany({
      where: and(eq(folders.workspaceId, workspace.id), isNull(folders.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    db.query.files.findMany({
      where: and(eq(files.workspaceId, workspace.id), isNull(files.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    db.query.notes.findMany({
      where: and(eq(notes.workspaceId, workspace.id), isNull(notes.deletedAt)),
      columns: noteMetadataColumns,
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    workspaceFavorites(userId, workspace.id),
  ])

  return {
    workspace: publicWorkspace(workspace),
    permissions: permissionsForMembership(role),
    files: applyFileMetadata(favorites.file, workspaceFiles, () => 'full_access'),
    folders: applyFolderMetadata(favorites.folder, workspaceFolders, () => 'full_access'),
    notes: applyNoteMetadata(favorites.note, workspaceNotes, () => 'full_access'),
  }
}

async function getSharedWorkspaceViewForWorkspace(
  userId: string,
  workspace: typeof workspaces.$inferSelect,
): Promise<WorkspaceView> {
  assertWorkspaceActive(workspace)

  const sharedRows = await listWorkspaceShares(userId, workspace.id)
  if (sharedRows.length === 0) {
    throw new ApiError(404, 'Workspace not found')
  }

  const [sharedResources, favorites] = await Promise.all([
    listSharedWorkspaceResources(workspace.id, sharedRows),
    workspaceFavorites(userId, workspace.id),
  ])
  const { folders: workspaceFolders, noteRefs: workspaceNoteRefs } = sharedResources

  const { folders: filteredFolders, notes: filteredNotes } = buildSharedWorkspaceTree({
    shares: sharedRows,
    folders: workspaceFolders,
    notes: workspaceNoteRefs,
  })

  const canUseTrash = sharedRows.some((row) => normalizeAccessLevel(row.accessLevel) === 'full_access')

  if (filteredFolders.length === 0 && filteredNotes.length === 0 && !canUseTrash) {
    throw new ApiError(404, 'Workspace not found')
  }

  const filteredNoteIds = filteredNotes.map((note) => note.id)
  const accessibleNoteRows = filteredNoteIds.length > 0
    ? await db.query.notes.findMany({
        where: and(inList(notes.id, filteredNoteIds), isNull(notes.deletedAt)),
        columns: noteMetadataColumns,
        orderBy: (table, { asc }) => [asc(table.createdAt)],
      })
    : []
  const accessibleNotesById = new Map(accessibleNoteRows.map((note) => [note.id, note]))
  const projectedNotes = filteredNotes.flatMap((note) => {
    const source = accessibleNotesById.get(note.id)
    return source ? [{ ...source, parentFolderId: note.parentFolderId }] : []
  })

  return {
    workspace: publicWorkspace(workspace),
    permissions: {
      membershipRole: null,
      canCreateRootEntries: false,
      canManageWorkspace: false,
      canUseTrash,
    },
    files: [],
    folders: applyFolderMetadata(favorites.folder, filteredFolders, (folder) =>
      resolveSharedResourceAccess(folder.id, 'folder', sharedRows, workspaceFolders),
    ),
    notes: applyNoteMetadata(favorites.note, projectedNotes, (note) =>
      resolveSharedResourceAccess(note.id, 'note', sharedRows, workspaceFolders, workspaceNoteRefs),
      (note, accessLevel) => {
        const sourceNote = workspaceNoteRefs.find((candidate) => candidate.id === note.id) ?? note
        return canDuplicateSharedNote(sourceNote, accessLevel, sharedRows, workspaceFolders, workspaceNoteRefs)
      },
    ),
  }
}

function publicWorkspace(workspace: typeof workspaces.$inferSelect) {
  return {
    id: workspace.id,
    createdByUserId: workspace.createdByUserId,
    handle: workspace.handle,
    name: workspace.name,
    image: workspace.image,
    suspendedAt: workspace.suspendedAt,
    suspendedByUserId: workspace.suspendedByUserId,
    suspensionReason: workspace.suspensionReason,
    config: workspace.config,
    default: workspace.default,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

function directlySharedWorkspaces(userId: string) {
  return db
    .select({ workspace: workspaces })
    .from(shares)
    .innerJoin(workspaces, eq(workspaces.id, shares.workspaceId))
    .where(and(
      eq(shares.granteeType, 'user'),
      eq(shares.granteeId, userId),
      visibleShareTarget(),
      sql`${workspaces.suspendedAt} is null`,
    ))
    .orderBy(sql`${workspaces.name} asc`)
}

export async function listAccessibleWorkspacesForUser(userId: string) {
  const [memberWorkspaces, sharedRows] = await Promise.all([
    listWorkspacesForUser(userId),
    directlySharedWorkspaces(userId),
  ])
  const memberWorkspaceIds = new Set(memberWorkspaces.map((workspace) => workspace.id))
  const sharedWorkspaces = new Map<string, typeof workspaces.$inferSelect>()
  for (const row of sharedRows) {
    if (!memberWorkspaceIds.has(row.workspace.id)) {
      sharedWorkspaces.set(row.workspace.id, row.workspace)
    }
  }

  return [
    ...memberWorkspaces,
    ...Array.from(sharedWorkspaces.values()).map((workspace) => ({
      ...workspace,
      accessKind: 'shared' as const,
      role: null,
    })),
  ]
}

function visitHref(workspaceHandle: string, visit: VisitRow) {
  if (visit.resourceType === 'note') {
    return `/${workspaceHandle}/notes/${visit.resourceId}`
  }

  if (visit.resourceType === 'folder') {
    return `/${workspaceHandle}/folders/${visit.resourceId}`
  }

  return `/${workspaceHandle}`
}

async function listSharedWorkspaceResources(
  workspaceId: string,
  sharedRows: Array<{ resourceType: string; resourceId: string }>,
) {
  const directFolderIds = sharedRows
    .filter((row) => row.resourceType === 'folder')
    .map((row) => row.resourceId)
  const directNoteIds = sharedRows
    .filter((row) => row.resourceType === 'note')
    .map((row) => row.resourceId)

  const [descendantFolders, directNoteRefs] = await Promise.all([
    listSharedFolderDescendants(workspaceId, directFolderIds),
    directNoteIds.length > 0
      ? db.query.notes.findMany({
          where: and(eq(notes.workspaceId, workspaceId), inList(notes.id, directNoteIds), isNull(notes.deletedAt)),
          columns: {
            id: true,
            parentFolderId: true,
          },
          orderBy: (table, { asc }) => [asc(table.createdAt)],
        })
      : [],
  ])

  const descendantFolderIds = descendantFolders.map((folder) => folder.id)
  const descendantNoteRefs = descendantFolderIds.length > 0
    ? await db.query.notes.findMany({
        where: and(eq(notes.workspaceId, workspaceId), inList(notes.parentFolderId, descendantFolderIds), isNull(notes.deletedAt)),
        columns: {
          id: true,
          parentFolderId: true,
        },
        orderBy: (table, { asc }) => [asc(table.createdAt)],
      })
    : []

  const noteRefsById = new Map<string, { id: string; parentFolderId: string | null }>()
  for (const note of [...directNoteRefs, ...descendantNoteRefs]) {
    noteRefsById.set(note.id, note)
  }

  return {
    folders: descendantFolders,
    noteRefs: Array.from(noteRefsById.values()),
  }
}

async function listSharedFolderDescendants(workspaceId: string, folderIds: Array<string>) {
  if (folderIds.length === 0) {
    return []
  }

  const result = await selectRows<typeof folders.$inferSelect>(sql`
    with recursive shared_folders as (
      select
        ${folders.id} as "id",
        ${folders.workspaceId} as "workspaceId",
        ${folders.name} as "name",
        ${folders.parentFolderId} as "parentFolderId",
        ${folders.deletedAt} as "deletedAt",
        ${folders.deletedBy} as "deletedBy",
        ${folders.createdAt} as "createdAt",
        ${folders.updatedAt} as "updatedAt"
      from ${folders}
      where ${folders.workspaceId} = ${workspaceId}
        and ${folders.deletedAt} is null
        and ${inList(folders.id, folderIds)}
      union
      select
        child.id as "id",
        child.workspace_id as "workspaceId",
        child.name as "name",
        child.parent_folder_id as "parentFolderId",
        child.deleted_at as "deletedAt",
        child.deleted_by as "deletedBy",
        child.created_at as "createdAt",
        child.updated_at as "updatedAt"
      from ${folders} child
      inner join shared_folders on child.parent_folder_id = shared_folders."id"
      where child.workspace_id = ${workspaceId}
        and child.deleted_at is null
    )
    select
      "id",
      "workspaceId",
      "name",
      "parentFolderId",
      "deletedAt",
      "deletedBy",
      "createdAt",
      "updatedAt"
    from shared_folders
    order by "id", "createdAt" asc
  `)

  return result
}
