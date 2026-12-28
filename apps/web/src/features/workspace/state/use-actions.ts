import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import type { EntryTarget, FileAsset, Folder, Note, NoteMetadata, WorkspaceData } from '@/lib/workspace/types'
import { requireWorkspace } from './tree-state'
import { useEntryCreation } from './use-entry-creation'
import { useEntryEdits } from './use-entry-edits'
import { useEntryMoves } from './use-entry-moves'
import { useEntryRename } from './use-entry-rename'
import { useTrashEntry } from './use-trash-entry'
import { useWorkspaceDownloads } from './use-workspace-downloads'

type UseWorkspaceActionsOptions = {
  activeNoteId: string | null
  data: WorkspaceData | null
  expandedFolders: Record<string, boolean>
  onSelectNotePath?: (
    noteId: string | null,
    options?: { replace?: boolean },
  ) => void
  onCreatedNoteReady?: (noteId: string) => void
  routeNote: Note | null
  setData: Dispatch<SetStateAction<WorkspaceData | null>>
  setExpandedFolders: Dispatch<SetStateAction<Record<string, boolean>>>
}

export function useWorkspaceActions({
  activeNoteId,
  data,
  expandedFolders,
  onSelectNotePath,
  onCreatedNoteReady,
  routeNote,
  setData,
  setExpandedFolders,
}: UseWorkspaceActionsOptions) {
  const selection = useRef<{ workspaceId?: string; noteId: string | null } | null>(null)
  useLayoutEffect(() => {
    selection.current = { workspaceId: data?.workspace.id, noteId: activeNoteId }
    return () => { selection.current = null; }
  }, [data?.workspace.id, activeNoteId])

  function stillSelected(workspaceId: string, ...notes: (string | null)[]) {
    const current = selection.current
    return current?.workspaceId === workspaceId && (!notes.length || notes.includes(current.noteId))
  }

  const getWorkspace = () => requireWorkspace(data)

  function expandParent(parentFolderId: string | null) {
    if (!parentFolderId) {
      return
    }

    setExpandedFolders((current) => ({ ...current, [parentFolderId]: true }))
  }

  const editEntry = useEntryEdits(data?.workspace.id)
  const fileRename = useEntryRename('file', editEntry, expandParent)
  const folderRename = useEntryRename('folder', editEntry, expandParent)
  const creation = useEntryCreation({
    activeNoteId, data, setData, stillSelected, expandParent, onSelectNotePath, onCreatedNoteReady,
    startRenameFolder: folderRename.start,
  })
  const trash = useTrashEntry({
    data, activeNoteId, expandedFolders, setData, setExpandedFolders, stillSelected, onSelectNotePath,
    cancelRenames(folders, files) {
      folderRename.cancelRemoved(folders)
      fileRename.cancelRemoved(files)
    },
  })
  const moves = useEntryMoves(getWorkspace, editEntry, trash, expandParent)
  const downloads = useWorkspaceDownloads(getWorkspace, routeNote)

  async function toggleNoteLock(note: NoteMetadata) {
    await editEntry({ action: 'lock', type: 'note', id: note.id, workspaceId: note.workspaceId, locked: !note.locked }).catch(() => undefined)
  }

  function favorite(type: EntryTarget['type']) {
    return async (row: NoteMetadata | Folder | FileAsset) => {
      await editEntry({ action: 'favorite', type, id: row.id, workspaceId: row.workspaceId, favorite: !row.favorite }).catch(() => undefined)
    }
  }

  return {
    ...creation,
    ...moves,
    ...downloads,
    fileRename,
    folderRename,
    removeFile: (file: FileAsset) => trash('file', file),
    removeFolder: (folder: Folder) => trash('folder', folder),
    removeNote: (note: NoteMetadata) => trash('note', note),
    toggleNoteLock,
    toggleNoteFavorite: favorite('note'),
    toggleFileFavorite: favorite('file'),
    toggleFolderFavorite: favorite('folder'),
  }
}
