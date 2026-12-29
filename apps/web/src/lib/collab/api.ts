import type { QueryClient } from '@tanstack/react-query'
import { fetchJson, HttpError } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import type { CollabUser } from '@/lib/collab/presence'
import type { Note } from '@/lib/workspace/types'

export type CollabSession =
  | {
      offline?: boolean
      endpoint: string
      initialContent: string
      initialState: string
      locked: true
      room: string
    }
  | {
      offline?: boolean
      endpoint: string
      expiresAt: string
      initialContent: string
      initialState: string
      locked: false
      room: string
      token: string
      user: CollabUser
    }

export function sessionFailure(error: unknown) {
  if (!(error instanceof HttpError)) return
  if (error.status === 401 || error.code === 'account_changed') return 'login'
  if (error.status === 403 || error.status === 404) return 'denied'
}

const inflightCollabSessions = new Map<string, Promise<CollabSession>>()
const openingMs = 3000
type OpeningSession = { started: number; userId: string; session: CollabSession }

// Hand off only the session requested for this navigation. Workspace events,
// edits and editor disposal already evict the corresponding query.
export function prepareCollabSession(
  client: QueryClient, noteId: string, userId: string, created?: Pick<OpeningSession, 'session' | 'started'>,
) {
  const started = created?.started ?? Date.now()
  return client.prefetchQuery({
    queryKey: queryKeys.collabSession(noteId),
    queryFn: async ({ signal }): Promise<OpeningSession> => ({
      started, userId, session: created?.session ?? await fetchCollabSession(noteId, userId, signal),
    }),
    retry: false,
    staleTime: 0,
    gcTime: openingMs,
  })
}

export async function openCollabSession(client: QueryClient, note: Note, userId: string, signal: AbortSignal) {
  const queryKey = queryKeys.collabSession(note.id)
  const query = client.getQueryCache().find<OpeningSession>({ queryKey })
  if (!query) return loadCollabSession(note.id, userId)
  // The request may be canceled by a permission or content event while we
  // wait. Verify that the same result is still in the cache before using it.
  if (query.state.fetchStatus === 'fetching') await query.promise?.catch(() => {})
  signal.throwIfAborted()
  const { data, isInvalidated, status, error } = query.state
  if (client.getQueryState(queryKey) === query.state) {
    client.removeQueries({ exact: true, queryKey })
    if (sessionFailure(error)) throw error
    const locked = note.locked || !note.permissions.canEditContent
    if (
      status === 'success' && !isInvalidated && data?.userId === userId &&
      Date.now() - data.started <= openingMs && data.session.locked === locked
    ) return data.session
  }
  return loadCollabSession(note.id, userId, true)
}

// A confirmed write must not reuse a request started before it completed.
export function loadCollabSession(noteId: string, userId: string, fresh = false) {
  if (fresh || typeof window === 'undefined') return fetchCollabSession(noteId, userId)

  const key = JSON.stringify([userId, noteId])
  const inflight = inflightCollabSessions.get(key)
  if (inflight) return inflight

  const request = fetchCollabSession(noteId, userId).finally(() => {
    inflightCollabSessions.delete(key)
  })
  inflightCollabSessions.set(key, request)
  return request
}

async function fetchCollabSession(noteId: string, userId: string, signal?: AbortSignal) {
  const session = await fetchJson<CollabSession>(`/api/collab/${noteId}/session`, {
    headers: { 'X-Classy-Account': userId },
    signal,
  })
  if (!session.locked && session.user.id !== userId) throw new HttpError(403, 'Account changed', { code: 'account_changed' })
  return session
}
