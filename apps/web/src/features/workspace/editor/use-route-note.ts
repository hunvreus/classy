import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { Note, WorkspaceData } from '@/lib/workspace/types'
import {
  getFirstFolderNoteId,
  openNoteParents,
  openSelectedParents,
} from '@/features/workspace/state/session-utils'
import { queryKeys } from '@/lib/query'
import { noteTimestamp } from '../state/tree-state'
import { noteQuery } from '../state/queries'
import { isOptimisticNoteId } from '@/lib/workspace/optimistic'
import { markPerf } from '@/lib/perf'
import { hasPendingNoteWork } from '@/lib/pending-work'
import { HttpError } from '@/lib/http'

type Options = {
  data: WorkspaceData | null
  folderId?: string
  loading: boolean
  noteId?: string
  onSelectNotePath?: (noteId: string | null, options?: { replace?: boolean }) => void | Promise<void>
  setExpandedFolders: Dispatch<SetStateAction<Record<string, boolean>>>
  suppressAutoNoteRedirect?: boolean
  workspaceHandle?: string
  workspaceId?: string
}

export function useRouteNote({
  data,
  folderId,
  loading,
  noteId,
  onSelectNotePath,
  setExpandedFolders,
  suppressAutoNoteRedirect = false,
  workspaceHandle,
  workspaceId: resolvedWorkspaceId,
}: Options) {
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null)
  const [noteUnavailable, setNoteUnavailable] = useState(false)
  const [folderUnavailable, setFolderUnavailable] = useState(false)
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [pendingNoteId, setPendingNoteId] = useState<string | null>(null)
  const onSelectNotePathRef = useRef(onSelectNotePath)
  const queryClient = useQueryClient()
  const workspaceId = resolvedWorkspaceId ?? data?.workspace.id ?? null
  const optimisticRouteNoteId = noteId ? isOptimisticNoteId(noteId) : false
  const canLoadRouteNote = Boolean(workspaceId && noteId && !optimisticRouteNoteId)
  const entry = useMemo(() => data?.notes.find(candidate => candidate.id === noteId), [data?.notes, noteId])
  const routeNoteMissingFromTree = Boolean(noteId && data && !entry)
  const query = noteQuery(workspaceId ?? '', noteId ?? '')
  const routeNoteQuery = useQuery({
    ...query,
    enabled: canLoadRouteNote,
    refetchOnMount: routeNoteMissingFromTree ? 'always' : undefined,
    staleTime: routeNoteMissingFromTree ? 0 : query.staleTime,
  })
  // Becoming stale does not trigger a fetch for an already mounted observer.
  // Broad tree invalidations can remove the current note without naming it.
  const { refetch } = routeNoteQuery
  useEffect(() => {
    if (canLoadRouteNote && routeNoteMissingFromTree) void refetch({ cancelRefetch: false })
  }, [canLoadRouteNote, noteId, refetch, routeNoteMissingFromTree, workspaceId])

  const verifyingAccess = routeNoteMissingFromTree && (routeNoteQuery.isFetching || routeNoteQuery.isError) && !routeNoteQuery.data?.deletedAt
  // React Query retains the previous successful value when a refetch fails.
  const loaded = noteId && !verifyingAccess && !isPermanentNoteLoadError(routeNoteQuery.error)
    ? routeNoteQuery.data ?? null
    : null
  // Entry refreshes carry lock, move and access changes. Only the note
  // query and the live editor supply the body.
  const routeNote = useMemo(() => {
    if (!entry || !loaded || loaded.deletedAt || noteTimestamp(loaded) > noteTimestamp(entry)) return loaded
    const updatedAt = entry.serverUpdatedAt && entry.serverUpdatedAt === loaded.serverUpdatedAt
      ? loaded.updatedAt : entry.updatedAt
    return { ...entry, content: loaded.content, updatedAt }
  }, [entry, loaded])
  const routeNoteLoading = Boolean(
    noteId &&
    canLoadRouteNote &&
    (routeNoteQuery.isPending || (routeNoteMissingFromTree && routeNoteQuery.isFetching)) &&
    !routeNote,
  )
  const visibleActiveNoteId = pendingNoteId ?? (noteId
    ? routeNote?.id ?? (routeNoteLoading ? noteId : activeNoteId)
    : activeNoteId)

  useEffect(() => {
    onSelectNotePathRef.current = onSelectNotePath
  }, [onSelectNotePath])

  useEffect(() => {
    setNoteUnavailable(false)
    setFolderUnavailable(false)
    setActiveFolderId(null)
    setActiveNoteId(null)
  }, [data?.workspace.id])

  useEffect(() => {
    setPendingNoteId(null)
  }, [workspaceId, noteId, folderId, suppressAutoNoteRedirect])

  const loadedId = routeNote?.id
  useEffect(() => {
    if (!data || loading) {
      return
    }

    if (workspaceHandle && data.workspace.handle !== workspaceHandle) {
      return
    }

    const routeFolder = folderId
      ? data.folders.find((folder) => folder.id === folderId) ?? null
      : null

    if (folderId && !routeFolder) {
      setFolderUnavailable(true)
      setNoteUnavailable(false)
      setActiveFolderId(null)
      setActiveNoteId(null)
      return
    }

    setFolderUnavailable(false)
    setActiveFolderId(routeFolder?.id ?? null)
    if (pendingNoteId && noteId !== pendingNoteId) {
      setNoteUnavailable(false)
      return
    }

    if (!noteId) {
      const folderNoteId = routeFolder ? getFirstFolderNoteId(data, routeFolder.id) : null
      const nextActiveNoteId = suppressAutoNoteRedirect
        ? null
        : folderNoteId ?? (folderId ? null : data.notes[0]?.id ?? null)
      setNoteUnavailable(false)
      setActiveNoteId(nextActiveNoteId)

      if (nextActiveNoteId || routeFolder) {
        setExpandedFolders((current) => openSelectedParents(current, data, nextActiveNoteId, routeFolder?.id ?? null))
      }

      if (nextActiveNoteId && !suppressAutoNoteRedirect) {
        onSelectNotePathRef.current?.(nextActiveNoteId, { replace: true })
      }
      return
    }

    setActiveNoteId(noteId)

    if (routeNoteQuery.isPending) {
      setNoteUnavailable(false)
      return
    }

    if (!loadedId && isPermanentNoteLoadError(routeNoteQuery.error)) {
      setNoteUnavailable(true)
      setActiveNoteId(null)
      return
    }

    if (!loadedId) {
      setNoteUnavailable(false)
      return
    }

    setNoteUnavailable(false)
    setActiveNoteId(loadedId)
    setExpandedFolders((current) => openNoteParents(current, data, loadedId))
  }, [data, folderId, loading, noteId, pendingNoteId, loadedId, routeNoteQuery.error, routeNoteQuery.isPending, setExpandedFolders, suppressAutoNoteRedirect, workspaceHandle])

  const selectNote = useCallback(
    (nextNoteId: string) => {
      markPerf('workspace.note.select', { noteId: nextNoteId })
      // Keep the current editor mounted until the navigation guard resolves.
      if (hasPendingNoteWork()) {
        void onSelectNotePathRef.current?.(nextNoteId)
        return
      }
      setPendingNoteId(nextNoteId === noteId ? null : nextNoteId)
      setActiveNoteId(nextNoteId)
      setNoteUnavailable(false)
      setExpandedFolders((current) => (data ? openNoteParents(current, data, nextNoteId) : current))
      const navigation = onSelectNotePathRef.current?.(nextNoteId)
      if (navigation) {
        // A navigation can be canceled without committing a different URL.
        const complete = () => setPendingNoteId(current => current === nextNoteId ? null : current)
        void navigation.then(complete, complete)
      }
    },
    [data, noteId, setExpandedFolders],
  )

  return {
    activeFolderId,
    activeNoteId: visibleActiveNoteId,
    folderUnavailable,
    noteUnavailable,
    routeNote,
    routeNoteLoading,
    noteFailure: canLoadRouteNote && !pendingNoteId && !routeNote && routeNoteQuery.isError &&
      !isPermanentNoteLoadError(routeNoteQuery.error) ? routeNoteQuery : null,
    setActiveNoteId,
    setRouteNote,
    selectNote,
  }

  function setRouteNote(action: SetStateAction<Note | null>) {
    if (!workspaceId || !noteId) {
      return
    }

    queryClient.setQueryData<Note | null>(queryKeys.note(workspaceId, noteId), (current) => {
      return typeof action === 'function'
        ? action(current ?? null)
        : action
    })
  }
}

function isPermanentNoteLoadError(error: unknown) {
  return error instanceof HttpError && (error.status === 403 || error.status === 404)
}
