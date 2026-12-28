import {
  hasRequiredAccess,
  maxAccess,
  normalizeAccessLevel,
  type AccessLevel,
  type ResourceType,
} from '@/server/workspace/permissions'

export type SharedResourceRow = {
  resourceType: string
  resourceId: string
  accessLevel?: string
}

type SharedFolder = {
  id: string
  parentFolderId: string | null
}

type SharedNote = {
  id: string
  parentFolderId: string | null
}

/**
 * Projects a workspace tree into the subset visible to a non-member.
 */
export function buildSharedWorkspaceTree<
  Folder extends SharedFolder,
  Note extends SharedNote,
>(input: {
  shares: Array<SharedResourceRow>
  folders: Array<Folder>
  notes: Array<Note>
}) {
  const folderById = new Map(input.folders.map((folder) => [folder.id, folder]))
  const childFoldersByParentId = new Map<string | null, Array<Folder>>()

  for (const folder of input.folders) {
    const key = folder.parentFolderId
    const current = childFoldersByParentId.get(key) ?? []
    current.push(folder)
    childFoldersByParentId.set(key, current)
  }

  const directlySharedFolderIds = new Set(
    input.shares.filter((row) => row.resourceType === 'folder').map((row) => row.resourceId),
  )
  const directlySharedNoteIds = new Set(
    input.shares.filter((row) => row.resourceType === 'note').map((row) => row.resourceId),
  )

  const folderScopeIds = new Set<string>()
  const queue = [...directlySharedFolderIds]
  while (queue.length > 0) {
    const folderId = queue.shift()
    if (!folderId || folderScopeIds.has(folderId)) {
      continue
    }

    folderScopeIds.add(folderId)

    const children = childFoldersByParentId.get(folderId) ?? []
    for (const child of children) {
      queue.push(child.id)
    }
  }

  const rootSharedFolderIds = new Set<string>()
  for (const folderId of directlySharedFolderIds) {
    let parentId = folderById.get(folderId)?.parentFolderId ?? null
    let hasSharedAncestor = false

    while (parentId) {
      if (directlySharedFolderIds.has(parentId)) {
        hasSharedAncestor = true
        break
      }
      parentId = folderById.get(parentId)?.parentFolderId ?? null
    }

    if (!hasSharedAncestor) {
      rootSharedFolderIds.add(folderId)
    }
  }

  const accessibleNoteIds = new Set(directlySharedNoteIds)

  for (const note of input.notes) {
    if (note.parentFolderId && folderScopeIds.has(note.parentFolderId)) {
      accessibleNoteIds.add(note.id)
    }
  }

  return {
    folders: input.folders
      .filter((folder) => folderScopeIds.has(folder.id))
      .map((folder) =>
        rootSharedFolderIds.has(folder.id)
          ? { ...folder, parentFolderId: null }
          : folder,
      ),
    notes: input.notes
      .filter((note) => accessibleNoteIds.has(note.id))
      .map((note) =>
        note.parentFolderId && !folderScopeIds.has(note.parentFolderId)
          ? { ...note, parentFolderId: null }
          : note,
      ),
  }
}

export function resolveSharedResourceAccess(
  resourceId: string,
  resourceType: ResourceType,
  shares: Array<SharedResourceRow>,
  folders: Array<SharedFolder>,
  notes: Array<SharedNote> = [],
): AccessLevel | null {
  const ancestorFolderIds = getResourceAncestorFolderIds(resourceId, resourceType, folders, notes)
  let best: AccessLevel | null = null

  for (const row of shares) {
    if (!row.accessLevel) {
      continue
    }

    const accessLevel = normalizeAccessLevel(row.accessLevel)
    if (row.resourceType === resourceType && row.resourceId === resourceId) {
      best = maxAccess(best, accessLevel)
      continue
    }

    if (row.resourceType === 'folder' && ancestorFolderIds.includes(row.resourceId)) {
      best = maxAccess(best, accessLevel)
    }
  }

  return best
}

export function canDuplicateSharedNote(
  note: SharedNote,
  accessLevel: AccessLevel,
  shares: Array<SharedResourceRow>,
  folders: Array<SharedFolder>,
  notes: Array<SharedNote>,
) {
  if (!hasRequiredAccess(accessLevel, 'edit') || !note.parentFolderId) {
    return false
  }

  const parentAccessLevel = resolveSharedResourceAccess(
    note.parentFolderId,
    'folder',
    shares,
    folders,
    notes,
  )

  return Boolean(parentAccessLevel && hasRequiredAccess(parentAccessLevel, 'edit'))
}

function getResourceAncestorFolderIds(
  resourceId: string,
  resourceType: ResourceType,
  folders: Array<SharedFolder>,
  notes: Array<SharedNote>,
) {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const ids: Array<string> = []
  let cursor = resourceType === 'folder'
    ? folderById.get(resourceId)?.parentFolderId ?? null
    : notes.find((note) => note.id === resourceId)?.parentFolderId ?? null

  while (cursor) {
    ids.push(cursor)
    cursor = folderById.get(cursor)?.parentFolderId ?? null
  }

  return ids
}
