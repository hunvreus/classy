import { useState } from 'react'

import { splitFileName } from '@/lib/workspace/names'
import type { FileAsset, Folder } from '@/lib/workspace/types'
import type { EditEntry } from './use-entry-edits'

type RenameEntry = Pick<FileAsset | Folder, 'id' | 'name' | 'workspaceId' | 'parentFolderId'>

type RenameSession = {
  id: string
  treeId: string
  workspaceId: string
  originalName: string
  extension: string
  draft: string
  error: string | null
  saving: boolean
}

export type EntryRename = {
  session: RenameSession | null
  start: (row: RenameEntry, treeId?: string) => void
  setDraft: (draft: string) => void
  cancel: () => void
  submit: () => Promise<boolean>
}

export function useEntryRename(
  type: 'file' | 'folder',
  edit: EditEntry,
  expandParent: (id: string | null) => void,
) {
  const [session, setSession] = useState<RenameSession | null>(null)

  function start(row: RenameEntry, treeId = 'workspace') {
    const { basename, extension } = type === 'file' ? splitFileName(row.name) : { basename: row.name, extension: '' }
    setSession({
      id: row.id, workspaceId: row.workspaceId, treeId, originalName: basename, extension,
      draft: basename, error: null, saving: false,
    })
    expandParent(row.parentFolderId)
  }

  function setDraft(draft: string) {
    setSession(current => current && { ...current, draft, error: null, saving: false })
  }

  function cancel() {
    setSession(null)
  }

  function cancelRemoved(ids: Set<string>) {
    setSession(current => current && ids.has(current.id) ? null : current)
  }

  async function submit() {
    if (!session) return true
    if (session.saving) return false
    const name = session.draft.trim()
    if (!name) {
      const error = type === 'file' ? 'File name is required.' : 'Folder name is required.'
      setSession({ ...session, error })
      return false
    }
    if (name === session.originalName) {
      cancel()
      return true
    }

    // The same row can be reopened or edited again while a save is in flight.
    const saving = { ...session, saving: true, error: null }
    setSession(saving)
    try {
      await edit({ action: 'rename', type, id: session.id, workspaceId: session.workspaceId, name })
      setSession(current => current === saving ? null : current)
      return true
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : 'Unable to rename ' + type + '.'
      setSession(current => current === saving ? { ...session, error, saving: false } : current)
      return false
    }
  }

  return { session, start, setDraft, cancel, submit, cancelRemoved }
}
