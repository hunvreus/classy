import type { Dispatch, SetStateAction } from 'react'
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { queryKeys } from '@/lib/query'
import { deleteFolder, deleteNote, deleteWorkspaceFile, restoreFolder, restoreNote, restoreWorkspaceFile } from '@/lib/workspace/api'
import type { EntryTarget, Note, WorkspaceData } from '@/lib/workspace/types'
import { collectFolderIds } from '@/lib/workspace/utils'
import { invalidateWorkspace } from './tree-state'

type Target = EntryTarget & { workspaceId: string, name: string }
type Entries = Pick<WorkspaceData, 'folders' | 'files' | 'notes'>
type Expanded = Record<string, boolean>
type Options = {
  activeNoteId: string | null
  data: WorkspaceData | null
  expandedFolders: Expanded
  setData: Dispatch<SetStateAction<WorkspaceData | null>>
  setExpandedFolders: Dispatch<SetStateAction<Expanded>>
  onSelectNotePath?: (id: string | null, options: { replace: boolean }) => void
  stillSelected: (workspaceId: string, ...notes: (string | null)[]) => boolean
  cancelRenames: (folders: Set<string>, files: Set<string>) => void
}

function removal(entries: Entries, target: Target) {
  const folders = target.type === 'folder' ? collectFolderIds(entries.folders, target.id) : new Set<string>()
  const nested = (row: { parentFolderId: string | null }) => row.parentFolderId !== null && folders.has(row.parentFolderId)
  const notes = new Set(entries.notes.filter(nested).map(note => note.id))
  const files = new Set(entries.files.filter(nested).map(file => file.id))
  if (target.type === 'note') notes.add(target.id)
  if (target.type === 'file') files.add(target.id)
  return { folders, notes, files }
}

// Reinsert only the deleted rows, preserving entries added or updated since
// the request started. A newer server value for a restored ID takes priority.
function reinsert<T extends { id: string }>(current: T[], before: T[], removed: Set<string>) {
  if (!removed.size) return current
  const present = new Set(current.map(row => row.id))
  const result: T[] = []
  let index = 0
  for (const row of before) {
    if (removed.has(row.id) && !present.has(row.id)) result.push(row)
    else if (index < current.length) result.push(current[index++])
  }
  return result.concat(current.slice(index))
}

function refresh(client: QueryClient, workspaceId: string) {
  invalidateWorkspace(client, workspaceId)
  void client.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) })
}

async function undo(client: QueryClient, target: Target) {
  const { workspaceId, id, name } = target
  try {
    switch (target.type) {
      case 'note':
        client.setQueryData(queryKeys.note(workspaceId, id), await restoreNote(workspaceId, id))
        break
      case 'file': await restoreWorkspaceFile(workspaceId, id); break
      case 'folder': await restoreFolder(workspaceId, id); break
    }
    refresh(client, workspaceId)
    toast.success(`Restored "${name}".`)
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Unable to restore.')
  }
}

export function useTrashEntry(options: Options) {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationKey: queryKeys.workspaceEntries(options.data?.workspace.id ?? ''),
    async mutationFn({ type, workspaceId, id }: Target) {
      switch (type) {
        case 'file': return deleteWorkspaceFile(workspaceId, id)
        case 'folder': return deleteFolder(workspaceId, id)
        case 'note': return deleteNote(workspaceId, id)
      }
    },
    async onMutate(target) {
      const { workspaceId } = target
      const { data, activeNoteId, onSelectNotePath, expandedFolders, setData, setExpandedFolders } = options
      const key = queryKeys.workspaceEntries(workspaceId)
      await client.cancelQueries({ queryKey: key })
      const before = client.getQueryData<Entries>(key) ?? data
      if (!before || data?.workspace.id !== workspaceId) throw new Error('Workspace unavailable.')
      const removed = removal(before, target)
      const cached = new Map<string, Note>()
      for (const id of removed.notes) {
        const queryKey = queryKeys.note(workspaceId, id)
        const note = client.getQueryData<Note>(queryKey)
        if (note) cached.set(id, note)
        client.removeQueries({ queryKey, exact: true })
        client.removeQueries({ queryKey: queryKeys.collabSession(id), exact: true })
      }
      const next = before.notes.filter(row => !removed.notes.has(row.id))
      setData(current => current?.workspace.id === workspaceId ? {
        ...current,
        notes: next,
        folders: before.folders.filter(row => !removed.folders.has(row.id)),
        files: before.files.filter(row => !removed.files.has(row.id)),
      } : current)
      const collapsed = Object.fromEntries(Object.entries(expandedFolders).filter(([id]) => removed.folders.has(id)))
      if (removed.folders.size) {
        setExpandedFolders(current => Object.fromEntries(Object.entries(current).filter(([id]) => !removed.folders.has(id))))
      }
      options.cancelRenames(removed.folders, removed.files)
      const redirect = activeNoteId && removed.notes.has(activeNoteId) && options.stillSelected(workspaceId, activeNoteId)
      const fallback = next[0]?.id ?? null
      // The root route resolves the last visit on the server. Don't ask
      // it for a landing page until deletion of the final note commits.
      if (redirect && fallback) onSelectNotePath?.(fallback, { replace: true })

      const rollback = () => {
        client.setQueryData<Entries>(key, current => current && ({
          notes: reinsert(current.notes, before.notes, removed.notes),
          files: reinsert(current.files, before.files, removed.files),
          folders: reinsert(current.folders, before.folders, removed.folders),
        }))
        for (const [id, note] of cached) {
          client.setQueryData<Note>(queryKeys.note(workspaceId, id), current => current ?? note)
        }
        if (removed.folders.size) setExpandedFolders(current => ({ ...collapsed, ...current }))
        if (redirect && fallback && options.stillSelected(workspaceId, activeNoteId, fallback)) {
          onSelectNotePath?.(activeNoteId, { replace: true })
        }
      }
      return {
        rollback,
        finishNavigation() {
          if (redirect && !fallback && options.stillSelected(workspaceId, activeNoteId)) {
            onSelectNotePath?.(null, { replace: true })
          }
        },
      }
    },
    onError(error, _target, context) {
      context?.rollback()
      toast.error(error.message || 'Action failed.')
    },
    onSuccess(result, target, context) {
      context?.finishNavigation()
      if (target.type === 'note') client.setQueryData(queryKeys.note(target.workspaceId, target.id), result)
      toast.success(`Moved "${target.name}" to trash.`, {
        action: { label: 'Undo', onClick: () => { void undo(client, target) } },
      })
    },
    onSettled(_result, _error, target) {
      refresh(client, target.workspaceId)
    },
  })
  return async (type: Target['type'], { id, workspaceId, name }: Omit<Target, 'type'>) => {
    await mutation.mutateAsync({ type, id, workspaceId, name }).catch(() => undefined)
  }
}
