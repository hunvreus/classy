import { useState } from 'react'

import type { EntryTarget, WorkspaceData } from '@/lib/workspace/types'
import { findEntry } from './tree-state'
import type { EditEntry } from './use-entry-edits'
import type { useTrashEntry } from './use-trash-entry'

type MoveDialog = {
  target: EntryTarget
  parentFolderId: string | null
  saving: boolean
}

export function useEntryMoves(
  getWorkspace: () => WorkspaceData,
  edit: EditEntry,
  trash: ReturnType<typeof useTrashEntry>,
  expandParent: (folderId: string | null) => void,
) {
  const [dragItem, setDragItem] = useState<EntryTarget | null>(null)
  const [dragTarget, setDragTarget] = useState<string | null>(null)
  const [dialog, setDialog] = useState<MoveDialog | null>(null)

  function openMove(type: EntryTarget['type']) {
    return ({ id, parentFolderId }: { id: string; parentFolderId: string | null }) => {
      setDialog({ target: { type, id }, parentFolderId, saving: false })
    }
  }

  function setMoveParentFolderId(parentFolderId: string | null) {
    setDialog(current => current && !current.saving ? { ...current, parentFolderId } : current)
  }

  function clearDrag() {
    setDragItem(null)
    setDragTarget(null)
  }

  async function move(item: EntryTarget, parentFolderId: string | null) {
    expandParent(parentFolderId)
    try {
      await edit({ action: 'move', ...item, workspaceId: getWorkspace().workspace.id, parentFolderId })
      return true
    } catch {
      // The mutation handles rollback and reports the failure.
      return false
    }
  }

  async function submitMoveDialog() {
    if (!dialog || dialog.saving) return
    const pending = { ...dialog, saving: true }
    setDialog(pending)
    const saved = await move(dialog.target, dialog.parentFolderId)
    setDialog(current => current === pending ? (saved ? null : dialog) : current)
  }

  async function dropItem(item: EntryTarget, parentFolderId: string | null) {
    clearDrag()
    await move(item, parentFolderId)
  }

  async function dropItemToTrash(item: EntryTarget) {
    clearDrag()
    const row = findEntry(getWorkspace(), item)
    if (row?.permissions.canDelete) await trash(item.type, row)
  }

  return {
    dragItem, dragTarget, setDragItem, setDragTarget, clearDrag, dropItem, dropItemToTrash,
    openMoveDialogForFile: openMove('file'),
    openMoveDialogForFolder: openMove('folder'),
    openMoveDialogForNote: openMove('note'),
    closeMoveDialog: () => setDialog(null),
    moveTarget: dialog?.target ?? null,
    moveParentFolderId: dialog?.parentFolderId ?? null,
    moving: dialog?.saving ?? false,
    setMoveParentFolderId, submitMoveDialog,
  }
}
