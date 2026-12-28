import type { WorkspaceData } from '@/lib/workspace/types'
import { collectFolderIds } from '@/lib/workspace/utils'

const EXPANDED_FOLDERS_STORAGE_PREFIX = 'classy-expanded-folders'

export function workspacePath(workspaceHandle: string, noteId: string | null | undefined) {
  return noteId ? `/${workspaceHandle}/notes/${noteId}` : `/${workspaceHandle}`
}

export function getFirstFolderNoteId(data: WorkspaceData, folderId: string) {
  const folderIds = collectFolderIds(data.folders, folderId)
  const notes = data.notes.filter((note) => note.parentFolderId && folderIds.has(note.parentFolderId))
  return notes.sort((left, right) => left.name.localeCompare(right.name))[0]?.id ?? null
}

export function loadExpandedFolders(data: WorkspaceData) {
  try {
    const storedExpandedFolders = window.localStorage.getItem(getExpandedFoldersStorageKey(data.workspace.id))
    if (!storedExpandedFolders) return {}
    const parsed = JSON.parse(storedExpandedFolders) as unknown

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }

    const folderIds = new Set(data.folders.map((folder) => folder.id))

    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([folderId, isOpen]) => folderIds.has(folderId) && typeof isOpen === 'boolean')
        .map(([folderId, isOpen]) => [folderId, isOpen]),
    )
  } catch {
    return {}
  }
}

export function persistExpandedFolders(workspaceId: string, expandedFolders: Record<string, boolean>) {
  try {
    window.localStorage.setItem(getExpandedFoldersStorageKey(workspaceId), JSON.stringify(expandedFolders))
  } catch {
    // Keep the current tree usable when browser storage is disabled or full.
  }
}

export function pruneExpandedFolders(data: WorkspaceData, expandedFolders: Record<string, boolean>) {
  const folderIds = new Set(data.folders.map((folder) => folder.id))
  return Object.fromEntries(
    Object.entries(expandedFolders).filter(([folderId]) => folderIds.has(folderId)),
  )
}

export function openNoteParents(expandedFolders: Record<string, boolean>, data: WorkspaceData, noteId: string | null) {
  const note = data.notes.find((candidate) => candidate.id === noteId)

  if (!note?.parentFolderId) {
    return expandedFolders
  }

  const foldersById = new Map(data.folders.map((folder) => [folder.id, folder]))
  const nextExpandedFolders = { ...expandedFolders }
  let folderId: string | null = note.parentFolderId

  while (folderId) {
    nextExpandedFolders[folderId] = true
    folderId = foldersById.get(folderId)?.parentFolderId ?? null
  }

  return nextExpandedFolders
}

export function openSelectedParents(
  expandedFolders: Record<string, boolean>,
  data: WorkspaceData,
  noteId: string | null,
  folderId: string | null,
) {
  const nextExpandedFolders = openNoteParents(expandedFolders, data, noteId)

  if (!folderId) {
    return nextExpandedFolders
  }

  nextExpandedFolders[folderId] = true
  const foldersById = new Map(data.folders.map((folder) => [folder.id, folder]))
  let parentFolderId = foldersById.get(folderId)?.parentFolderId ?? null

  while (parentFolderId) {
    nextExpandedFolders[parentFolderId] = true
    parentFolderId = foldersById.get(parentFolderId)?.parentFolderId ?? null
  }

  return nextExpandedFolders
}

function getExpandedFoldersStorageKey(workspaceId: string) {
  return `${EXPANDED_FOLDERS_STORAGE_PREFIX}:${workspaceId}`
}
