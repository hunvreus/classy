import type { Folder, NoteMetadata } from '@/lib/workspace/types'
import { fetchJson } from '@/lib/http'
import type { Heading } from '@/lib/editor/headings'

export function loadHeadings(workspaceId: string, noteId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ noteId })
  return fetchJson<{ items: { id: string; headings: Heading[] }[] }>(
    `/api/workspaces/${workspaceId}/headings?${query}`, { signal })
}

export function searchWorkspaceHeadings(workspaceId: string, q: string, exclude: string, signal: AbortSignal) {
  const query = new URLSearchParams({ q, exclude })
  return fetchJson<{ items: { id: string; heading: Heading }[] }>(
    `/api/workspaces/${workspaceId}/headings?${query}`, { signal })
}

export type WorkspaceSearchItem =
  | { type: 'folder'; item: Folder; path: string }
  | { type: 'note'; item: NoteMetadata; path: string }

export function searchWorkspace(workspaceId: string, query: string, limit = 25) {
  const trimmedQuery = query.trim()

  if (!trimmedQuery) {
    return Promise.resolve({ items: [] as Array<WorkspaceSearchItem> })
  }

  const url = new URL(`/api/workspaces/${workspaceId}/search`, 'http://localhost')
  url.searchParams.set('q', trimmedQuery)
  url.searchParams.set('limit', String(limit))

  return fetchJson<{ items: Array<WorkspaceSearchItem> }>(`${url.pathname}${url.search}`)
}
