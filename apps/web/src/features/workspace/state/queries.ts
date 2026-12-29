import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { prepareCollabSession } from '@/lib/collab/api'
import { timePerf } from '@/lib/perf'
import { NOTE_QUERY_STALE_TIME_MS, queryKeys } from '@/lib/query'
import { listWorkspaces, loadNote, loadWorkspaceById, loadWorkspaceEntries } from '@/lib/workspace/api'
import { isOptimisticNoteId } from '@/lib/workspace/optimistic'
import { waitForEntryWrites } from './tree-state'

export function workspaceQueries(client: QueryClient, workspaceId: string) {
  return {
    metadata: queryOptions({
      queryKey: queryKeys.workspaceView(workspaceId),
      queryFn: () => timePerf('workspace.shell.metadata-query', { workspaceId }, () => loadWorkspaceById(workspaceId)),
    }),
    entries: queryOptions({
      queryKey: queryKeys.workspaceEntries(workspaceId),
      queryFn: async ({ queryKey, signal }) => {
        await waitForEntryWrites(client, queryKey, signal)
        return timePerf('workspace.shell.entries-query', { workspaceId }, () => loadWorkspaceEntries(workspaceId))
      },
    }),
  }
}

export function workspaceListQuery(workspaceId: string) {
  return queryOptions({
    queryKey: queryKeys.workspaces(),
    queryFn: () => timePerf('workspace.shell.workspaces-query', { workspaceId }, listWorkspaces),
  })
}

export function noteQuery(workspaceId: string, noteId: string) {
  return queryOptions({
    queryKey: queryKeys.note(workspaceId, noteId),
    queryFn: () => timePerf('workspace.note.query', { workspaceId, noteId }, () => loadNote(workspaceId, noteId)),
    staleTime: NOTE_QUERY_STALE_TIME_MS,
  })
}

// Only a committed navigation should request a collaboration session.
// The mounted queries still own refreshes, errors and optimistic updates.
export function prefetchNoteRoute(client: QueryClient, workspaceId: string, noteId: string, userId: string) {
  if (isOptimisticNoteId(noteId) || client.isMutating({ mutationKey: queryKeys.workspaceEntries(workspaceId) })) return
  const { metadata, entries } = workspaceQueries(client, workspaceId)
  const workspaces = workspaceListQuery(workspaceId)
  if (!client.getQueryState(metadata.queryKey)) void client.prefetchQuery(metadata)
  if (!client.getQueryState(entries.queryKey)) void client.prefetchQuery(entries)
  if (!client.getQueryState(workspaces.queryKey)) void client.prefetchQuery(workspaces)

  const note = noteQuery(workspaceId, noteId)
  if (client.getQueryData(note.queryKey)) return
  void client.prefetchQuery(note)
  if (navigator.onLine) void prepareCollabSession(client, noteId, userId)
}
