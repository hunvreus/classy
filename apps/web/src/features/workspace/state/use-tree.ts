import { onFileUploaded } from '@/lib/files/api'
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { Note, WorkspaceData, WorkspaceMetadata } from '@/lib/workspace/types'
import {
  loadExpandedFolders,
  persistExpandedFolders,
  pruneExpandedFolders,
  workspacePath,
} from '@/features/workspace/state/session-utils'
import { useAppEvents } from '@/hooks/use-app-events'
import { createWorkspace } from '@/lib/workspace/api'
import { queryKeys } from '@/lib/query'
import { workspaceQueries } from './queries'
import { markPerf } from '@/lib/perf'
import { parseWorkspaceEvent } from '@/lib/workspace/events'
import {
  upsertById,
  upsertNoteReplacingOptimistic,
} from '@/features/workspace/state/tree-state'

type Options = {
  noteId?: string
  onSelectWorkspacePath?: (path: string, options?: { replace?: boolean }) => void
  workspaceId: string | undefined
}

export function useWorkspaceTree({ noteId, onSelectWorkspacePath, workspaceId }: Options) {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({})
  const [expandedWorkspaceId, setExpandedWorkspaceId] = useState<string>()
  const noteIdRef = useRef(noteId)
  const onSelectWorkspacePathRef = useRef(onSelectWorkspacePath)
  const queryClient = useQueryClient()

  const queries = workspaceQueries(queryClient, workspaceId ?? '')
  const enabled = Boolean(workspaceId)
  const workspaceQuery = useQuery({ ...queries.metadata, enabled })
  const entriesQuery = useQuery({ ...queries.entries, enabled })
  const workspacesQuery = useQuery({ ...queries.workspaces, enabled })
  const data = useMemo<WorkspaceData | null>(() => {
    if (!workspaceQuery.data || !entriesQuery.data || !workspacesQuery.data) {
      return null
    }

    const workspaces = workspacesQuery.data.workspaces.some((workspace) => workspace.id === workspaceQuery.data.workspace.id)
      ? workspacesQuery.data.workspaces
      : [...workspacesQuery.data.workspaces, { ...workspaceQuery.data.workspace, accessKind: 'shared' as const, role: null }]

    return {
      ...workspaceQuery.data,
      files: entriesQuery.data.files,
      folders: entriesQuery.data.folders,
      notes: entriesQuery.data.notes,
      workspaces,
    }
  }, [entriesQuery.data, workspaceQuery.data, workspacesQuery.data])
  const failed = [workspaceQuery, entriesQuery, workspacesQuery].filter(query => query.isError)
  const loading = !workspaceId
    ? false
    : workspaceQuery.isPending || entriesQuery.isPending || workspacesQuery.isPending

  useEffect(() => {
    onSelectWorkspacePathRef.current = onSelectWorkspacePath
  }, [onSelectWorkspacePath])

  useEffect(() => {
    noteIdRef.current = noteId
  }, [noteId])

  // Reset before effects run, so the previous tree cannot overwrite the
  // destination workspace's stored expansion when both queries are cached.
  if (data && expandedWorkspaceId !== data.workspace.id) {
    setExpandedWorkspaceId(data.workspace.id)
    setExpandedFolders(loadExpandedFolders(data))
  }

  useEffect(() => {
    if (!data) {
      return
    }

    const prunedExpandedFolders = pruneExpandedFolders(data, expandedFolders)

    if (Object.keys(prunedExpandedFolders).length !== Object.keys(expandedFolders).length) {
      setExpandedFolders(prunedExpandedFolders)
    }
  }, [data, expandedFolders])

  useEffect(() => {
    if (!data) {
      return
    }

    persistExpandedFolders(data.workspace.id, expandedFolders)
  }, [data, expandedFolders])

  useEffect(() => {
    if (!workspaceId) return
    return onFileUploaded(workspaceId, () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.searches(workspaceId) })
    })
  }, [queryClient, workspaceId])

  useAppEvents({
    enabled: Boolean(workspaceId),
    onReconnect: () => {
      if (workspaceId) {
        invalidateReconnectQueries(queryClient, workspaceId, noteIdRef.current)
      }
    },
    onWorkspaceEvent: (data) => {
      if (workspaceId) {
        applyWorkspaceEvent(queryClient, workspaceId, data, noteIdRef.current)
      }
    },
    workspaceId,
  })

  const createAndSwitchWorkspace = useCallback(
    async (name: string, handle: string) => {
      const workspace = await createWorkspace(name, handle)
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
      onSelectWorkspacePathRef.current?.(workspacePath(workspace.handle, null))
    },
    [queryClient],
  )

  const setData = useCallback(
    (action: SetStateAction<WorkspaceData | null>) => {
      if (!workspaceId) {
        return
      }

      const currentWorkspaceView = queryClient.getQueryData<WorkspaceMetadata>(queryKeys.workspaceView(workspaceId))
      const currentEntries = queryClient.getQueryData<Pick<WorkspaceData, 'files' | 'folders' | 'notes'>>(queryKeys.workspaceEntries(workspaceId))
      const current = currentWorkspaceView && currentEntries
        ? { ...currentWorkspaceView, ...currentEntries, workspaces: data?.workspaces ?? [] }
        : data
      const next = typeof action === 'function'
        ? action(current ?? null)
        : action

      if (!next) {
        queryClient.removeQueries({ exact: true, queryKey: queryKeys.workspaceView(workspaceId) })
        queryClient.removeQueries({ exact: true, queryKey: queryKeys.workspaceEntries(workspaceId) })
        return
      }

      queryClient.setQueryData(queryKeys.workspaceView(workspaceId), {
        workspace: next.workspace,
        permissions: next.permissions,
      })
      queryClient.setQueryData(queryKeys.workspaceEntries(workspaceId), {
        files: next.files,
        folders: next.folders,
        notes: next.notes,
      })
    },
    [data, queryClient, workspaceId],
  )

  return {
    data,
    error: failed[0]?.error,
    retry: () => failed.forEach(query => void query.refetch()),
    expandedFolders,
    loading,
    setData,
    setExpandedFolders,
    createAndSwitchWorkspace,
  }
}

function invalidateReconnectQueries(queryClient: ReturnType<typeof useQueryClient>, workspaceId: string, noteId: string | undefined) {
  markPerf('workspace.invalidate.reconnect', { noteId, workspaceId })
  void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.notifications() })
  void queryClient.invalidateQueries({ queryKey: queryKeys.searches(workspaceId) })
  invalidateWorkspaceNoteQueries(queryClient, workspaceId, noteId)

  if (noteId) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.noteRefs(workspaceId, noteId) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.noteComments(workspaceId, noteId) })
  }
}

export function applyWorkspaceEvent(
  queryClient: ReturnType<typeof useQueryClient>, workspaceId: string, data: string, activeNoteId?: string,
) {
  const event = parseWorkspaceEvent(data)
  if (!event || event.workspaceId !== workspaceId) {
    return
  }

  markPerf('workspace.event.apply', {
    entryType: 'entryType' in event ? event.entryType : undefined,
    eventType: event.type,
    noteId: 'noteId' in event ? event.noteId : undefined,
    workspaceId,
  })

  function invalidateNote(noteId: string) {
    if (noteId !== activeNoteId) void queryClient.invalidateQueries({ queryKey: queryKeys.note(workspaceId, noteId) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.noteHistory(workspaceId, noteId) })
  }

  if (event.type === 'refs.invalidate') {
    if (event.noteIds?.length) {
      void queryClient.invalidateQueries({ queryKey: ['fileRefs', workspaceId] })
      markPerf('workspace.invalidate.refs', { count: event.noteIds.length, workspaceId })
      for (const noteId of event.noteIds) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.noteRefs(workspaceId, noteId) })
      }
      return
    }

    markPerf('workspace.invalidate.refs', { scope: 'workspace', workspaceId })
    invalidateWorkspaceRefQueries(queryClient, workspaceId)
    return
  }

  if (event.type === 'entries.invalidate' || event.type === 'entry.content' || 'entryType' in event) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.searches(workspaceId) })
  }

  if (event.type === 'entry.content') {
    const { noteId, updatedAt } = event
    queryClient.setQueryData<Pick<WorkspaceData, 'files' | 'folders' | 'notes'>>(
      queryKeys.workspaceEntries(workspaceId),
      current => {
        const index = current?.notes.findIndex(note => note.id === noteId) ?? -1
        if (!current || index === -1 || current.notes[index].updatedAt >= updatedAt) return current
        const notes = current.notes.slice()
        notes[index] = { ...notes[index], updatedAt }
        return { ...current, notes }
      },
    )
    invalidateNote(noteId)
    queryClient.removeQueries({ exact: true, queryKey: queryKeys.collabSession(noteId) })
    return
  }

  if (event.type === 'entries.invalidate') {
    markPerf('workspace.invalidate.entries', { noteId: event.noteId, workspaceId })
    if (event.noteId) {
      invalidateNote(event.noteId)
      queryClient.removeQueries({ exact: true, queryKey: queryKeys.collabSession(event.noteId) })
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) })
    invalidateWorkspaceRefQueries(queryClient, workspaceId)
    return
  }

  if (event.type === 'comments.invalidate') {
    if (event.noteId) {
      markPerf('workspace.invalidate.comments', { noteId: event.noteId, workspaceId })
      void queryClient.invalidateQueries({ queryKey: queryKeys.noteComments(workspaceId, event.noteId) })
      return
    }

    markPerf('workspace.invalidate.comments', { scope: 'workspace', workspaceId })
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const [type, queryWorkspaceId] = query.queryKey
        return type === 'noteComments' && queryWorkspaceId === workspaceId
      },
    })
    return
  }

  if (event.type === 'activity.invalidate') {
    if (event.noteId) {
      markPerf('workspace.invalidate.note', { noteId: event.noteId, reason: 'activity', workspaceId })
      invalidateNote(event.noteId)
    }

    if (event.noteId) {
      markPerf('workspace.invalidate.activity-note', { noteId: event.noteId, workspaceId })
      void queryClient.invalidateQueries({ queryKey: queryKeys.noteEvents(workspaceId, event.noteId) })
      return
    }

    markPerf('workspace.invalidate.activity-note', { scope: 'workspace', workspaceId })
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const [type, queryWorkspaceId] = query.queryKey
        return type === 'noteEvents' && queryWorkspaceId === workspaceId
      },
    })
    return
  }

  queryClient.setQueryData<Pick<WorkspaceData, 'files' | 'folders' | 'notes'> | undefined>(
    queryKeys.workspaceEntries(workspaceId),
    (current) => {
      if (!current) {
        return current
      }

      if (event.type === 'entry.removed') {
        return event.entryType === 'folder'
          ? {
              ...current,
              folders: current.folders.filter((folder) => folder.id !== event.id),
            }
          : {
              ...current,
              notes: current.notes.filter((note) => note.id !== event.id),
            }
      }

      return event.entryType === 'folder'
        ? {
            ...current,
            folders: upsertById(current.folders, event.entry),
          }
        : {
            ...current,
            notes: upsertNoteReplacingOptimistic(current.notes, event.entry),
      }
    },
  )

  if (event.type === 'entry.removed' || event.type === 'entry.restored') {
    markPerf('workspace.invalidate.trash', { eventType: event.type, workspaceId })
    void queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) })
  }

  markPerf('workspace.invalidate.refs', { reason: event.type, scope: 'workspace', workspaceId })
  invalidateWorkspaceRefQueries(queryClient, workspaceId)

  if (event.type !== 'entry.removed' && event.entryType === 'note') {
    queryClient.setQueryData<Note | null>(queryKeys.note(workspaceId, event.entry.id), (current) => {
      if (!current) {
        return current
      }

      return {
        ...current,
        ...event.entry,
        content: current.content,
      }
    })
  }
}

function invalidateWorkspaceNoteQueries(queryClient: ReturnType<typeof useQueryClient>, workspaceId: string, activeNoteId?: string) {
  markPerf('workspace.invalidate.notes', { scope: 'workspace', workspaceId })
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const [type, queryWorkspaceId, noteId] = query.queryKey
      return type === 'note' && queryWorkspaceId === workspaceId && noteId !== activeNoteId
    },
  })
}

function invalidateWorkspaceRefQueries(queryClient: ReturnType<typeof useQueryClient>, workspaceId: string) {
  markPerf('workspace.invalidate.refs-predicate', { scope: 'workspace', workspaceId })
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const [type, queryWorkspaceId] = query.queryKey
      return (type === 'noteRefs' || type === 'fileRefs') && queryWorkspaceId === workspaceId
    },
  })
}
