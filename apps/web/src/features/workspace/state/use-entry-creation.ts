import { useRef, type Dispatch, type SetStateAction } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { noteMetadata } from '@/features/workspace/notes/metadata'
import { prepareCollabSession } from '@/lib/collab/api'
import { accountId } from '@/lib/offline/storage'
import { markPerf, measurePerf, timePerf } from '@/lib/perf'
import { queryKeys } from '@/lib/query'
import { createFolder, createNote, duplicateNote } from '@/lib/workspace/api'
import { DEFAULT_NOTE_CONTENT, allocateUniqueEntryName, deriveNoteName } from '@/lib/workspace/names'
import { OPTIMISTIC_NOTE_ID_PREFIX } from '@/lib/workspace/optimistic'
import type { Folder, Note, NoteMetadata, WorkspaceData } from '@/lib/workspace/types'
import { invalidateWorkspace, requireWorkspace, upsertById } from './tree-state'

type CreationOptions = {
  activeNoteId: string | null
  data: WorkspaceData | null
  onSelectNotePath?: (noteId: string | null, options?: { replace?: boolean }) => void
  onCreatedNoteReady?: (noteId: string) => void
  setData: Dispatch<SetStateAction<WorkspaceData | null>>
  stillSelected: (workspaceId: string, ...notes: (string | null)[]) => boolean
  expandParent: (id: string | null) => void
  startRenameFolder: (folder: Folder, treeId: string) => void
}

export function useEntryCreation({
  activeNoteId, data, setData, stillSelected, expandParent, startRenameFolder, onSelectNotePath, onCreatedNoteReady,
}: CreationOptions) {
  const queryClient = useQueryClient()
  const latestCreate = useRef<string | null>(null)

  function ownsCreation(context: { workspaceId: string; previousActiveNoteId: string | null; optimisticNoteId: string }) {
    return latestCreate.current === context.optimisticNoteId &&
      stillSelected(context.workspaceId, context.optimisticNoteId, context.previousActiveNoteId)
  }

  const createNoteMutation = useMutation({
    mutationKey: queryKeys.workspaceEntries(data?.workspace.id ?? ''),
    onMutate: async ({ parentFolderId, workspaceId }) => {
      const trigger = document.activeElement
      const queryKey = queryKeys.workspaceEntries(workspaceId)
      const interrupted = queryClient.isFetching({ queryKey }) > 0
      await queryClient.cancelQueries({ queryKey })
      const workspace = requireWorkspace(data)
      if (workspace.workspace.id !== workspaceId) throw new Error('Workspace unavailable.')
      const optimisticNote = newNote(workspace, parentFolderId)
      queryClient.setQueryData(queryKeys.note(workspaceId, optimisticNote.id), optimisticNote)
      setData((current) =>
        current && { ...current, notes: upsertById(current.notes, noteMetadata(optimisticNote)) },
      )
      expandParent(parentFolderId)
      latestCreate.current = optimisticNote.id
      onSelectNotePath?.(optimisticNote.id)

      // TanStack can replace the observer callbacks after a route change.
      // Retain the original tree setter until this specific request settles.
      return {
        interrupted,
        optimisticNoteId: optimisticNote.id,
        previousActiveNoteId: activeNoteId,
        workspaceId,
        // Some browsers keep the New note button focused until the editor opens.
        canFocus: () => document.activeElement === trigger || document.activeElement === document.body,
        finish(note?: Note) {
          queryClient.removeQueries({ exact: true, queryKey: queryKeys.note(workspaceId, optimisticNote.id) })
          setData(current => {
            if (current?.workspace.id !== workspaceId) return current
            const notes = current.notes.filter(row => row.id !== optimisticNote.id)
            return { ...current, notes: note ? upsertById(notes, noteMetadata(note)) : notes }
          })
        },
      }
    },
    mutationFn: async ({ parentFolderId, workspaceId }: { parentFolderId: string | null; workspaceId: string }) => {
      // Keep the one-use token out of both the note cache and mutation result.
      const started = Date.now()
      const { session, ...note } = await timePerf('workspace.note.create.api', { parentFolderId, workspaceId },
        () => createNote(workspaceId, parentFolderId))
      if (session && !session.locked && session.user.id === accountId()) {
        await prepareCollabSession(queryClient, note.id, session.user.id, { session, started })
      }
      return note
    },
    onError: (error, _variables, context) => {
      if (context) {
        context.finish()
        if (ownsCreation(context)) onSelectNotePath?.(context.previousActiveNoteId, { replace: true })
      }
      toast.error(error instanceof Error ? error.message : 'Unable to create note.')
    },
    onSettled: (_note, error, { workspaceId }, context) => {
      // A committed create already supplied the complete row. Resume any tree
      // refresh interrupted by the optimistic insert, including on failure.
      if (error || context?.interrupted) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
      }
    },
    onSuccess: (note, { parentFolderId }, context) => {
      measurePerf('workspace.note.create.success', 'workspace.note.create.start', { noteId: note.id })
      queryClient.setQueryData(queryKeys.note(note.workspaceId, note.id), note)
      context?.finish(note)
      void queryClient.invalidateQueries({ queryKey: queryKeys.searches(note.workspaceId) })
      if (context && ownsCreation(context)) {
        onSelectNotePath?.(note.id, { replace: true })
        if (context.canFocus()) onCreatedNoteReady?.(note.id)
        expandParent(parentFolderId)
      } else {
        queryClient.removeQueries({ exact: true, queryKey: queryKeys.collabSession(note.id) })
      }
    },
  })

  const createFolderMutation = useMutation({
    mutationFn: ({ parentFolderId, workspaceId }: { parentFolderId: string | null; treeId: string; workspaceId: string }) =>
      createFolder(workspaceId, parentFolderId),
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'Unable to create folder.')
    },
    onSuccess: (folder, { treeId }) => {
      invalidateWorkspace(queryClient, folder.workspaceId)
      if (!stillSelected(folder.workspaceId)) return
      setData((current) =>
        current && { ...current, folders: upsertById(current.folders, folder) },
      )
      expandParent(folder.id)
      startRenameFolder(folder, treeId)
    },
  })

  const duplicateNoteMutation = useMutation({
    mutationFn: ({ note }: { note: NoteMetadata; origin: string | null }) => duplicateNote(note.workspaceId, note.id),
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'Unable to duplicate note.')
    },
    onSuccess: (note, { origin }) => {
      queryClient.setQueryData(queryKeys.note(note.workspaceId, note.id), note)
      setData(current => current?.workspace.id === note.workspaceId
        ? { ...current, notes: upsertById(current.notes, noteMetadata(note)) } : current)
      if (stillSelected(note.workspaceId, origin)) onSelectNotePath?.(note.id)
      invalidateWorkspace(queryClient, note.workspaceId)
    },
  })

  async function addNote(parentFolderId: string | null) {
    markPerf('workspace.note.create.start', { parentFolderId })
    await createNoteMutation.mutateAsync({ parentFolderId, workspaceId: requireWorkspace(data).workspace.id }).catch(() => undefined)
  }

  async function addFolder(parentFolderId: string | null, treeId = 'workspace') {
    await createFolderMutation.mutateAsync({ parentFolderId, treeId, workspaceId: requireWorkspace(data).workspace.id }).catch(() => undefined)
  }

  async function copyNote(note: NoteMetadata) {
    await duplicateNoteMutation.mutateAsync({ note, origin: activeNoteId }).catch(() => undefined)
  }

  return { addNote, addFolder, copyNote }
}

function newNote(workspace: WorkspaceData, parentFolderId: string | null): Note {
  const now = new Date().toISOString()
  const siblingNames = [...workspace.folders, ...workspace.notes]
    .filter(row => row.parentFolderId === parentFolderId && !row.deletedAt)
    .map(row => row.name)
  return {
    id: `${OPTIMISTIC_NOTE_ID_PREFIX}${crypto.randomUUID()}`,
    workspaceId: workspace.workspace.id,
    name: allocateUniqueEntryName(
      deriveNoteName(DEFAULT_NOTE_CONTENT),
      siblingNames,
      'Untitled',
    ),
    locked: false,
    favorite: false,
    permissions: {
      canComment: false,
      canCreateChildren: false,
      canDelete: false,
      canDuplicate: false,
      canEditContent: false,
      canFavorite: false,
      canLock: false,
      canMove: false,
      canRename: false,
      canShare: false,
    },
    parentFolderId,
    deletedAt: null,
    deletedBy: null,
    content: DEFAULT_NOTE_CONTENT,
    createdAt: now,
    updatedAt: now,
  }
}
