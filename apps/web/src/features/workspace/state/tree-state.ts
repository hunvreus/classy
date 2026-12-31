import type { QueryClient } from '@tanstack/react-query'
import type { EntryTarget, NoteMetadata, WorkspaceData } from '@/lib/workspace/types'
import { queryKeys } from '@/lib/query'
import {
  isOptimisticNoteId,
  optimisticNoteIdentityKey,
} from "@/lib/workspace/optimistic";

// A browser clock can lead the server by minutes. It may update the label
// and sort order but must never outrank a lock, move or access change.
export function noteTimestamp(note: NoteMetadata) {
  return note.serverUpdatedAt ?? note.updatedAt
}

export function localEditTime(note: NoteMetadata, updatedAt: string) {
  return { serverUpdatedAt: noteTimestamp(note), updatedAt }
}

export function requireWorkspace(data: WorkspaceData | null) {
  if (!data) throw new Error('Workspace unavailable.')
  return data
}

export function findEntry(entries: Pick<WorkspaceData, 'files' | 'folders' | 'notes'>, target: EntryTarget) {
  const rows = target.type === 'file' ? entries.files : target.type === 'note' ? entries.notes : entries.folders
  return rows.find(row => row.id === target.id)
}

export function upsertById<T extends { id: string }>(items: Array<T>, item: T) {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) {
    return [...items, item];
  }

  return items.map((candidate) => candidate.id === item.id ? item : candidate);
}

export function upsertNoteReplacingOptimistic<T extends { id: string; name: string; parentFolderId: string | null }>(
  notes: Array<T>,
  note: T,
) {
  if (isOptimisticNoteId(note.id)) {
    return upsertById(notes, note);
  }

  const noteIdentity = optimisticNoteIdentityKey(note);
  return upsertById(
    notes.filter((candidate) => {
      return !isOptimisticNoteId(candidate.id)
        || optimisticNoteIdentityKey(candidate) !== noteIdentity;
    }),
    note,
  );
}

// An SSE invalidation or an earlier write can request a refetch while
// other rows are optimistic. Wait on the cache itself: a React observer
// can lag the mutation by a render. Each writer cancels older reads.
export async function waitForEntryWrites(client: QueryClient, mutationKey: readonly string[], signal: AbortSignal) {
  const pending = () => client.isMutating({ mutationKey }) > 0
  if (!pending()) return
  await new Promise<void>(resolve => {
    const stop = client.getMutationCache().subscribe(() => {
      if (!pending()) finish()
    })
    function finish() {
      stop()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
  signal.throwIfAborted()
}

export function invalidateWorkspace(client: QueryClient, workspaceId: string) {
  void client.invalidateQueries({ queryKey: queryKeys.searches(workspaceId) })
  void client.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
  void client.invalidateQueries({ queryKey: queryKeys.workspaceView(workspaceId) })
}
