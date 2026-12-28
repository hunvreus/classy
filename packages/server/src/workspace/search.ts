import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { headingBatchSize } from '@classy/contracts/link-target'

import { db } from '@/db'
import { folders, notes } from '@/db/app-schema'
import { inList } from '@/db/lists'
import { searchOutlines } from '@/db/note-outlines'
import { searchNotes } from '@/db/search'
import { documentHeadings } from '@/lib/editor/headings'
import { ApiError } from '@/server/api-error'
import { buildFolderPathMap } from './entry'
import { applyFolderMetadata, applyNoteMetadata, workspaceFavorites } from './metadata'
import { getWorkspaceMembership } from './permissions'
import { getWorkspaceView, type WorkspaceView } from './view'

async function readableNotes(userId: string, workspaceId: string) {
  const membership = await getWorkspaceMembership(userId, workspaceId)
  const active = and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt))
  if (membership) return active
  const view = await getWorkspaceView(userId, workspaceId)
  return and(active, inList(notes.id, view.notes.map(note => note.id)))
}

export async function searchWorkspaceHeadings(userId: string, workspaceId: string, query: string, exclude: string | null) {
  if (query.length > 1024 || (exclude && exclude.length > 128)) throw new ApiError(400, 'Invalid heading search')
  const readable = await readableNotes(userId, workspaceId)
  const scope = and(readable, exclude ? ne(notes.id, exclude) : undefined)!
  return searchOutlines(workspaceId, scope, query.trim().toLowerCase())
}

export async function workspaceHeadings(userId: string, workspaceId: string, ids: string[]) {
  if (!ids.length || ids.length > headingBatchSize || ids.some(id => !id || id.length > 128)) {
    throw new ApiError(400, 'Invalid note selection')
  }
  const readable = await readableNotes(userId, workspaceId)
  const rows = await db.select({ id: notes.id, content: notes.content }).from(notes)
    .where(and(readable, inArray(notes.id, ids)))
  return rows.map(({ id, content }) => ({ id, headings: documentHeadings(content) }))
}

type WorkspaceSearchItem =
  | { type: 'folder'; item: WorkspaceView['folders'][number]; path: string }
  | { type: 'note'; item: WorkspaceView['notes'][number]; path: string }

async function searchEntries(userId: string, workspaceId: string, query: string, limit: number) {
  const membership = await getWorkspaceMembership(userId, workspaceId)
  if (!membership) {
    // Guests search visible titles and paths only. Never run a full-text
    // query over the rest of the workspace on their behalf.
    const view = await getWorkspaceView(userId, workspaceId)
    const term = query.toLocaleLowerCase()
    const notes = view.notes
      .filter(note => note.name.toLocaleLowerCase().includes(term))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
    return { folders: view.folders, notes }
  }

  const [folderRows, matches, favorites] = await Promise.all([
    db.query.folders.findMany({
      where: and(eq(folders.workspaceId, workspaceId), isNull(folders.deletedAt)),
      orderBy: (table, { asc }) => [asc(table.createdAt)],
    }),
    searchNotes(workspaceId, query, limit),
    workspaceFavorites(userId, workspaceId),
  ])
  return {
    folders: applyFolderMetadata(favorites.folder, folderRows, () => 'full_access'),
    notes: applyNoteMetadata(favorites.note, matches, () => 'full_access'),
  }
}

export async function searchWorkspaceForUser(
  userId: string,
  workspaceId: string,
  query: string | null,
  limit: number | null,
) {
  const normalizedQuery = query?.trim() ?? ''
  const searchLimit = clampSearchLimit(limit)

  if (!normalizedQuery || !/[\p{L}\p{N}]/u.test(normalizedQuery)) {
    return []
  }

  const { folders, notes } = await searchEntries(userId, workspaceId, normalizedQuery, searchLimit)
  const paths = buildFolderPathMap(folders)
  const parentPath = (row: { parentFolderId: string | null }) => paths.get(row.parentFolderId ?? '') ?? ''
  const items: WorkspaceSearchItem[] = notes.map(item => ({ type: 'note', item, path: parentPath(item) }))
  if (items.length >= searchLimit) return items

  const term = normalizedQuery.toLocaleLowerCase()
  const matches = folders.filter(folder => `${folder.name}\n${parentPath(folder)}`.toLocaleLowerCase().includes(term))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, searchLimit - items.length)
  for (const item of matches) items.push({ type: 'folder', item, path: parentPath(item) })
  return items
}

function clampSearchLimit(input: number | null) {
  if (!input || !Number.isFinite(input)) {
    return 25
  }

  return Math.min(100, Math.max(1, Math.trunc(input)))
}
