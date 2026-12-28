import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { queryKeys } from '@/lib/query'
import {
  moveFile, moveFolder, moveNote, renameFile, renameFolder,
  updateFileFavorite, updateFolderFavorite, updateNoteFavorite, updateNoteLock,
} from '@/lib/workspace/api'
import { splitFileName } from '@/lib/workspace/names'
import type { EntryTarget, FileAsset, Note, NoteMetadata, WorkspaceData } from '@/lib/workspace/types'
import { findEntry, invalidateWorkspace } from './tree-state'
import { patchWorkspaceFile, patchWorkspaceFolder, patchWorkspaceNote } from './optimistic'

type Entries = Pick<WorkspaceData, 'files' | 'folders' | 'notes'>
type Edit = { workspaceId: string } & (
  | (EntryTarget & { action: 'move', parentFolderId: string | null })
  | (EntryTarget & { action: 'favorite', favorite: boolean })
  | { type: 'note', id: string, action: 'lock', locked: boolean }
  | { type: 'file' | 'folder', id: string, action: 'rename', name: string }
)
export type EditEntry = (edit: Edit) => Promise<Patch>
type Patch = Partial<Pick<NoteMetadata, 'name' | 'parentFolderId' | 'favorite' | 'locked' | 'permissions'> & Pick<FileAsset, 'path'>>

const moves = { file: moveFile, folder: moveFolder, note: moveNote }
const favorites = { file: updateFileFavorite, folder: updateFolderFavorite, note: updateNoteFavorite }

// Responses include unrelated metadata and, for notes, a possibly older copy
// of the document. Apply only fields owned by this action.
async function save(edit: Edit): Promise<Patch> {
  const { type, workspaceId, id } = edit
  switch (edit.action) {
    case 'favorite': {
      const { favorite } = await favorites[type](workspaceId, id, edit.favorite)
      return { favorite }
    }
    case 'lock': {
      const { locked, permissions } = await updateNoteLock(workspaceId, id, edit.locked)
      return { locked, permissions }
    }
    case 'move': {
      const row = await moves[type](workspaceId, id, edit.parentFolderId)
      return {
        name: row.name, parentFolderId: row.parentFolderId, permissions: row.permissions,
        ...('path' in row && { path: row.path }),
      }
    }
    case 'rename': {
      if (edit.type === 'folder') {
        const { name } = await renameFolder(workspaceId, id, edit.name)
        return { name }
      }
      const { name, path } = await renameFile(workspaceId, id, edit.name)
      return { name, path }
    }
  }
}

type Row = Pick<NoteMetadata, 'name' | 'parentFolderId' | 'favorite'> & { locked?: boolean }
type Change = { field: keyof Row, before: Patch, after: Patch }

function patch(entries: Entries, target: EntryTarget, fields: Patch) {
  switch (target.type) {
    case 'file': return patchWorkspaceFile(entries, target.id, fields)
    case 'note': return patchWorkspaceNote(entries, target.id, fields)
    case 'folder': return patchWorkspaceFolder(entries, target.id, fields)
  }
}

function change(entries: Entries, edit: Edit): Change | undefined {
  const row: Row | undefined = findEntry(entries, edit)
  if (!row) return
  switch (edit.action) {
    case 'favorite': return { field: 'favorite', before: { favorite: row.favorite }, after: { favorite: edit.favorite } }
    case 'move': return { field: 'parentFolderId', before: { parentFolderId: row.parentFolderId }, after: { parentFolderId: edit.parentFolderId } }
    case 'lock': return row.locked !== undefined ? { field: 'locked', before: { locked: row.locked }, after: { locked: edit.locked } } : undefined
    case 'rename': {
      const suffix = edit.type === 'file' ? splitFileName(row.name).extension : ''
      return { field: 'name', before: { name: row.name }, after: { name: edit.name + suffix } }
    }
  }
}

export function useEntryEdits(workspaceId?: string) {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationKey: queryKeys.workspaceEntries(workspaceId ?? ''),
    mutationFn: save,
    async onMutate(edit) {
      const key = queryKeys.workspaceEntries(edit.workspaceId)
      await client.cancelQueries({ queryKey: key })
      const entries = client.getQueryData<Entries>(key)
      const optimistic = entries && change(entries, edit)
      if (entries && optimistic) client.setQueryData(key, patch(entries, edit, optimistic.after))
      return optimistic
    },
    onSettled(result, error, edit, optimistic) {
      const { workspaceId, id } = edit
      const key = queryKeys.workspaceEntries(workspaceId)
      const entries = client.getQueryData<Entries>(key)
      const row: Row | undefined = entries && findEntry(entries, edit)
      // Ignore a delayed response in both caches if this field changed again.
      const current = !optimistic || row?.[optimistic.field] === optimistic.after[optimistic.field]
      const fields = result ?? optimistic?.before
      if (current && fields && entries && row) client.setQueryData(key, patch(entries, edit, fields))
      if (current && result && edit.type === 'note') {
        client.setQueryData<Note | null>(queryKeys.note(workspaceId, id), current =>
          current ? { ...current, ...result } : current,
        )
      }
      if (error && edit.action !== 'rename') toast.error(error.message || 'Action failed.')
      invalidateWorkspace(client, workspaceId)
    },
  })
  return mutation.mutateAsync
}
