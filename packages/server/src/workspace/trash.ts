import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { db } from '@/db'
import { files, folders, notes, workspaces } from '@/db/app-schema'
import { inList } from '@/db/lists'
import { buildFolderPathMap } from './entry'
import { getWorkspaceMembership } from './permissions'
import { listSharedRowsForUser } from './projection'
import { buildSharedWorkspaceTree } from './shared-view'

export type TrashItem = {
  deletedAt: string
  id: string
  kind: 'file' | 'folder' | 'note'
  name: string
  path: string
  preview: string
}

export async function listTrashForUser(userId: string, workspaceId: string): Promise<TrashItem[]> {
  const membership = await getWorkspaceMembership(userId, workspaceId)
  const grants = membership ? null : await listSharedRowsForUser(userId, workspaceId)
  const full = grants?.filter(row => row.accessLevel === 'full_access')
  if (full) {
    if (!full.length) return []
    const active = await db.query.workspaces.findFirst({
      where: and(eq(workspaces.id, workspaceId), isNull(workspaces.suspendedAt)), columns: { id: true },
    })
    if (!active) return []
  }

  // A guest can see a parent in a path with view access but needs full
  // access to restore an item. Only load previews for restorable notes.
  const all = await db.query.folders.findMany({
    where: eq(folders.workspaceId, workspaceId),
    columns: { id: true, name: true, parentFolderId: true, deletedAt: true },
  })
  const visible = grants ? buildSharedWorkspaceTree({ folders: all, notes: [], shares: grants }).folders : all
  const restorable = full ? buildSharedWorkspaceTree({ folders: all, notes: [], shares: full }).folders : all
  const folderIds = restorable.map(row => row.id)
  const noteIds = full?.filter(row => row.resourceType === 'note').map(row => row.resourceId)
  const [fileRows, noteRows] = await Promise.all([
    db.query.files.findMany({
      columns: { id: true, name: true, deletedAt: true, parentFolderId: true },
      where: and(eq(files.workspaceId, workspaceId), isNotNull(files.deletedAt),
        full ? inList(files.parentFolderId, folderIds) : undefined),
    }),
    db.query.notes.findMany({
      columns: { id: true, name: true, deletedAt: true, parentFolderId: true },
      extras: { preview: sql<string>`substr(${notes.content}, 1, 240)`.as('preview') },
      where: and(eq(notes.workspaceId, workspaceId), isNotNull(notes.deletedAt),
        noteIds ? or(inList(notes.id, noteIds), inList(notes.parentFolderId, folderIds)) : undefined),
    }),
  ])

  const allowedFolders = new Set(folderIds)
  const paths = buildFolderPathMap(visible)
  function item(
    kind: TrashItem['kind'],
    row: { id: string, name: string, parentFolderId: string | null, deletedAt: string | null },
    preview = '',
  ): TrashItem {
    return {
      kind, id: row.id, name: row.name, deletedAt: row.deletedAt ?? '', preview,
      path: row.parentFolderId ? paths.get(row.parentFolderId) ?? '' : '',
    }
  }
  return [
    ...fileRows.map(row => item('file', row)),
    ...all.filter(row => row.deletedAt && (!full || allowedFolders.has(row.id))).map(row => item('folder', row)),
    ...noteRows.map(row => item('note', row, row.preview)),
  ].sort(compareTrashItems)
}

function compareTrashItems(left: TrashItem, right: TrashItem) {
  const deletedAt = right.deletedAt.localeCompare(left.deletedAt)
  if (deletedAt !== 0) {
    return deletedAt
  }

  const leftPath = trashItemPath(left)
  const rightPath = trashItemPath(right)
  if (isAncestorPath(leftPath, rightPath)) {
    return -1
  }
  if (isAncestorPath(rightPath, leftPath)) {
    return 1
  }

  const leftDepth = pathDepth(leftPath)
  const rightDepth = pathDepth(rightPath)
  if (leftDepth !== rightDepth) {
    return leftDepth - rightDepth
  }

  const kind = trashKindRank(left.kind) - trashKindRank(right.kind)
  if (kind !== 0) {
    return kind
  }

  return leftPath.localeCompare(rightPath, undefined, { sensitivity: 'base' })
}

function trashItemPath(item: TrashItem) {
  return item.path ? `${item.path} / ${item.name}` : item.name
}

function isAncestorPath(parent: string, child: string) {
  return normalizePath(child).startsWith(`${normalizePath(parent)}/`)
}

function pathDepth(path: string) {
  return normalizePath(path).split('/').filter(Boolean).length
}

function normalizePath(path: string) {
  return path
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('/')
    .toLocaleLowerCase()
}

function trashKindRank(kind: TrashItem['kind']) {
  if (kind === 'folder') {
    return 0
  }
  if (kind === 'note') {
    return 1
  }
  return 2
}
