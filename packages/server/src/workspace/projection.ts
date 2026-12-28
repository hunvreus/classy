import { and, eq, inArray, or } from 'drizzle-orm'

import { db } from '@/db'
import { files, folders, notes, shares } from '@/db/app-schema'
import { buildSharedWorkspaceTree, type SharedResourceRow } from '@/server/workspace/shared-view'

type ProjectableFolder = {
  id: string
  name?: string
  parentFolderId: string | null
}

type ProjectableNote = {
  id: string
  name?: string
  parentFolderId: string | null
}

type ProjectableFile = {
  id: string
  name?: string
  parentFolderId: string | null
}

export type SharedResourceProjection = {
  visibleFileIds: Set<string>
  visibleFolderIds: Set<string>
  visibleFolderPathById: Map<string, string>
  visibleFolderSegmentsById: Map<string, Array<string>>
  visibleNoteIds: Set<string>
}

export async function loadSharedResourceProjectionForUser(userId: string, workspaceId: string) {
  const [shareRows, folderRows, noteRows, fileRows] = await Promise.all([
    listSharedRowsForUser(userId, workspaceId),
    db.query.folders.findMany({
      where: eq(folders.workspaceId, workspaceId),
      columns: { id: true, name: true, parentFolderId: true },
    }),
    db.query.notes.findMany({
      where: eq(notes.workspaceId, workspaceId),
      columns: { id: true, name: true, parentFolderId: true },
    }),
    db.query.files.findMany({
      where: eq(files.workspaceId, workspaceId),
      columns: { id: true, name: true, parentFolderId: true },
    }),
  ])

  return buildSharedResourceProjection({
    files: fileRows,
    folders: folderRows,
    notes: noteRows,
    shares: shareRows,
  })
}

export async function listSharedRowsForUser(userId: string, workspaceId: string): Promise<Array<SharedResourceRow>> {
  return db.query.shares.findMany({
    where: and(
      eq(shares.workspaceId, workspaceId),
      or(
        and(eq(shares.granteeType, 'user'), eq(shares.granteeId, userId)),
        and(eq(shares.granteeType, 'public'), eq(shares.granteeId, '*')),
      ),
      inArray(shares.resourceType, ['note', 'folder']),
    ),
    columns: {
      accessLevel: true,
      resourceId: true,
      resourceType: true,
    },
  })
}

export function buildSharedResourceProjection(input: {
  files?: Array<ProjectableFile>
  folders: Array<ProjectableFolder>
  notes: Array<ProjectableNote>
  shares: Array<SharedResourceRow>
}): SharedResourceProjection {
  const { folders: visibleFolders, notes: visibleNotes } = buildSharedWorkspaceTree({
    shares: input.shares,
    folders: input.folders,
    notes: input.notes,
  })
  const visibleFolderIds = new Set(visibleFolders.map((folder) => folder.id))
  const visibleFolderSegmentsById = buildVisibleFolderSegmentMap(visibleFolders)
  const visibleFolderPathById = new Map(
    Array.from(visibleFolderSegmentsById.entries()).map(([id, segments]) => [id, segments.join('/')]),
  )

  return {
    visibleFileIds: new Set(
      (input.files ?? [])
        .filter((file) => file.parentFolderId && visibleFolderIds.has(file.parentFolderId))
        .map((file) => file.id),
    ),
    visibleFolderIds,
    visibleFolderPathById,
    visibleFolderSegmentsById,
    visibleNoteIds: new Set(visibleNotes.map((note) => note.id)),
  }
}

function buildVisibleFolderSegmentMap(folders: Array<ProjectableFolder>) {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const segmentsById = new Map<string, Array<string>>()

  function segmentsFor(folder: ProjectableFolder): Array<string> {
    const existing = segmentsById.get(folder.id)
    if (existing) {
      return existing
    }

    const name = folder.name ?? ''
    const parentSegments = folder.parentFolderId
      ? segmentsFor(folderById.get(folder.parentFolderId) ?? { id: folder.parentFolderId, name: '', parentFolderId: null })
      : []
    const segments = [...parentSegments, name].filter(Boolean)
    segmentsById.set(folder.id, segments)
    return segments
  }

  for (const folder of folders) {
    segmentsFor(folder)
  }

  return segmentsById
}
