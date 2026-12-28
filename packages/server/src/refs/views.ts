import { and, eq, sql } from 'drizzle-orm'

import { db } from '@/db'
import { files, folders, notes, refs } from '@/db/app-schema'
import { selectRows } from '@/db/operations'
import { ApiError } from '@/server/api-error'
import { requireNotePermission } from '@/server/workspace/permissions'
import { buildSharedResourceProjection, listSharedRowsForUser, type SharedResourceProjection } from '@/server/workspace/projection'
import { sourceFolderPathFor } from '@/server/workspace/resolve'

type NoteRefsView = {
  backlinks: Array<{
    note: {
      id: string
      name: string
      path: string
      url: string
    }
    refs: Array<RefView>
  }>
  outbound: Array<RefView>
}

type RefView = {
  id: string
  kind: string
  rawHref: string
  resolvedPath: string | null
  target: {
    id: string
    name: string
    type: 'external' | 'file' | 'note' | 'unresolved'
    url: string | null
  }
}

type RefProjection = SharedResourceProjection | null
type RefEntry = { id: string; name: string; parentFolderId: string | null }

// Start each lookup at an ID. A workspace filter with ID IN (...) can still
// scan all active siblings in SQLite. UNION visits a shared ancestor only once.
function linkedEntries(workspaceId: string, noteIds: Set<string>, fileIds: Set<string>) {
  if (!noteIds.size && !fileIds.size) return []
  return selectRows<RefEntry & { kind: 'note' | 'file' | 'folder' }>(sql`
    with recursive entries(kind, id, name, parentFolderId) as (
      select 'note', n.id, n.name, n.parent_folder_id
      from json_each(${JSON.stringify([...noteIds])}) ids cross join ${notes} n on n.id = ids.value
      where n.workspace_id = ${workspaceId} and n.deleted_at is null
      union
      select 'file', f.id, f.name, f.parent_folder_id
      from json_each(${JSON.stringify([...fileIds])}) ids cross join ${files} f on f.id = ids.value
      where f.workspace_id = ${workspaceId} and f.deleted_at is null
      union
      select 'folder', p.id, p.name, p.parent_folder_id
      from entries e cross join ${folders} p on p.id = e.parentFolderId
      where p.workspace_id = ${workspaceId} and p.deleted_at is null
    )
    select * from entries
  `)
}

/**
 * Lists inbound and outbound refs for one note.
 * Side effects: none; inbound source notes are permission-filtered for the requesting user.
 */
export async function listNoteRefsForUser(
  userId: string,
  workspaceId: string,
  noteId: string,
): Promise<NoteRefsView> {
  const { note, workspace, role } = await requireNotePermission(userId, noteId, 'view')
  assertWorkspace(note.workspaceId, workspaceId)
  return listResourceRefs(userId, workspace, Boolean(role), 'note', note.id)
}

// Call only after authorizing the target. Shared viewers also need access to each source.
export async function listResourceRefs(
  userId: string,
  workspace: { id: string; handle: string },
  isMember: boolean,
  targetType: 'note' | 'file',
  targetId: string,
): Promise<NoteRefsView> {
  const [inboundRows, outboundRows] = await Promise.all([
    db.query.refs.findMany({
      where: and(eq(refs.workspaceId, workspace.id), eq(refs.targetType, targetType), eq(refs.targetId, targetId)),
      orderBy: (table, { asc }) => [asc(table.sourceNoteId), asc(table.anchorStart)],
    }),
    targetType === 'file' ? [] : db.query.refs.findMany({
      where: and(eq(refs.workspaceId, workspace.id), eq(refs.sourceNoteId, targetId)),
      orderBy: (table, { asc }) => [asc(table.anchorStart)],
    }),
  ])
  if (!inboundRows.length && !outboundRows.length) return { backlinks: [], outbound: [] }

  const inboundBySource = new Map<string, Array<typeof refs.$inferSelect>>()
  for (const row of inboundRows) {
    const rows = inboundBySource.get(row.sourceNoteId) ?? []
    rows.push(row)
    inboundBySource.set(row.sourceNoteId, rows)
  }
  const ids = { note: new Set(inboundBySource.keys()), file: new Set<string>() }
  if (inboundRows.length) ids[targetType].add(targetId)
  for (const { targetType, targetId } of outboundRows) {
    if (targetId && (targetType === 'note' || targetType === 'file')) ids[targetType].add(targetId)
  }
  const [entries, shares] = await Promise.all([
    linkedEntries(workspace.id, ids.note, ids.file),
    isMember ? null : listSharedRowsForUser(userId, workspace.id),
  ])
  const noteById = new Map<string, RefEntry>()
  const fileById = new Map<string, RefEntry>()
  const foldersById = new Map<string, RefEntry>()
  const byKind = { note: noteById, file: fileById, folder: foldersById }
  for (const entry of entries) byKind[entry.kind].set(entry.id, entry)
  const projection = shares && buildSharedResourceProjection({
    files: [...fileById.values()],
    folders: [...foldersById.values()],
    notes: [...noteById.values()],
    shares,
  })
  const view = (row: typeof refs.$inferSelect) => toRefView(row, workspace.handle, noteById, fileById, projection)
  const backlinks = []

  for (const [sourceNoteId, rows] of inboundBySource) {
    const sourceNote = noteById.get(sourceNoteId)
    if (!sourceNote) {
      continue
    }

    // Projection visibility must match requireNotePermission(..., 'view') for non-members.
    if (projection && !projection.visibleNoteIds.has(sourceNote.id)) {
      continue
    }

    backlinks.push({
      note: {
        id: sourceNote.id,
        name: sourceNote.name,
        path: projection
          ? safeParentFolderPath(sourceNote.parentFolderId, projection)
          : sourceFolderPathFor(sourceNote, { foldersById }),
        url: `/${workspace.handle}/notes/${sourceNote.id}`,
      },
      refs: rows.map(view),
    })
  }

  return {
    backlinks,
    outbound: outboundRows.map(view),
  }
}

function toRefView(
  ref: typeof refs.$inferSelect,
  workspaceHandle: string,
  noteById: Map<string, RefEntry>,
  fileById: Map<string, RefEntry>,
  projection: RefProjection = null,
): RefView {
  if (projection && ref.targetType === 'note' && ref.targetId && !projection.visibleNoteIds.has(ref.targetId)) {
    return unresolvedRefView(ref)
  }

  if (projection && ref.targetType === 'file' && ref.targetId && !projection.visibleFileIds.has(ref.targetId)) {
    return unresolvedRefView(ref)
  }

  if (ref.targetType === 'note' && ref.targetId) {
    const note = noteById.get(ref.targetId)
    const resolvedPath = projection && note
      ? safeResourcePath(note.name, note.parentFolderId, projection)
      : ref.resolvedPath
    return {
      id: ref.id,
      kind: ref.kind,
      rawHref: ref.rawHref,
      resolvedPath,
      target: {
        id: ref.targetId,
        name: note?.name ?? resolvedPath ?? ref.rawHref,
        type: 'note',
        url: `/${workspaceHandle}/notes/${ref.targetId}`,
      },
    }
  }

  if (ref.targetType === 'file' && ref.targetId) {
    const file = fileById.get(ref.targetId)
    const resolvedPath = projection && file
      ? safeResourcePath(file.name, file.parentFolderId, projection)
      : ref.resolvedPath
    return {
      id: ref.id,
      kind: ref.kind,
      rawHref: ref.rawHref,
      resolvedPath,
      target: {
        id: ref.targetId,
        name: file?.name ?? resolvedPath ?? ref.rawHref,
        type: 'file',
        url: `/api/workspaces/${ref.workspaceId}/files/${ref.targetId}/content`,
      },
    }
  }

  return {
    id: ref.id,
    kind: ref.kind,
    rawHref: ref.rawHref,
    resolvedPath: projection && ref.targetType === 'unresolved' ? null : ref.resolvedPath,
    target: {
      id: ref.targetId ?? ref.rawHref,
      name: projection && ref.targetType === 'unresolved' ? ref.rawHref : ref.resolvedPath ?? ref.rawHref,
      type: ref.targetType as RefView['target']['type'],
      url: ref.targetType === 'external' ? ref.rawHref : null,
    },
  }
}

function safeResourcePath(name: string, parentFolderId: string | null, projection: SharedResourceProjection) {
  const parentPath = safeParentFolderPath(parentFolderId, projection)
  return [parentPath, name].filter(Boolean).join('/')
}

function safeParentFolderPath(parentFolderId: string | null, projection: SharedResourceProjection) {
  if (!parentFolderId) {
    return ''
  }

  return projection.visibleFolderPathById.get(parentFolderId) ?? ''
}

function unresolvedRefView(ref: typeof refs.$inferSelect): RefView {
  return {
    id: ref.id,
    kind: ref.kind,
    rawHref: ref.rawHref,
    resolvedPath: null,
    target: {
      id: ref.rawHref,
      name: ref.rawHref,
      type: 'unresolved',
      url: null,
    },
  }
}

function assertWorkspace(actualWorkspaceId: string, expectedWorkspaceId: string) {
  if (actualWorkspaceId !== expectedWorkspaceId) {
    throw new ApiError(404, 'Note not found')
  }
}
