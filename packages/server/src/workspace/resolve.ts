import { indexWorkspaceLinks, resolveWorkspaceLink, type WorkspaceLinks } from '@classy/contracts/workspace-links'

type WorkspaceTargetType = 'external' | 'file' | 'note' | 'unresolved'
type WorkspaceTargetEntry = { id: string; type: 'file' | 'note'; path: string }

export type WorkspaceResolveGraph = WorkspaceLinks<WorkspaceTargetEntry> & {
  byId: Record<'file' | 'note', Map<string, WorkspaceTargetEntry>>
  foldersById: Map<string, { id: string; name: string; parentFolderId: string | null }>
}

export type WorkspaceResolvedHref = {
  targetType: WorkspaceTargetType
  targetId: string | null
  resolvedPath: string | null
}

/**
 * Creates a lookup graph for resolving workspace note and file hrefs.
 * Side effects: none.
 */
export function createWorkspaceResolveGraph(input: {
  files: Array<{ id: string; path: string }>
  folders: Array<{ id: string; name: string; parentFolderId: string | null }>
  notes: Array<{ id: string; name: string; parentFolderId: string | null }>
}): WorkspaceResolveGraph {
  const foldersById = new Map(input.folders.map((folder) => [folder.id, folder]))
  const byId: WorkspaceResolveGraph['byId'] = { file: new Map(), note: new Map() }
  for (const file of input.files) {
    byId.file.set(file.id, { id: file.id, type: 'file', path: file.path })
  }
  for (const note of input.notes) {
    const folder = sourceFolderPathFor(note, { foldersById })
    const path = folder ? folder + '/' + note.name : note.name
    byId.note.set(note.id, { id: note.id, type: 'note', path })
  }
  return {
    byId,
    foldersById,
    ...indexWorkspaceLinks([...byId.file.values(), ...byId.note.values()]),
  }
}

export function resolveWorkspaceHref(
  sourceFolderPath: string,
  href: string,
  graph: WorkspaceResolveGraph,
): WorkspaceResolvedHref {
  const { targetType, target, resolvedPath } = resolveWorkspaceLink(graph, sourceFolderPath, href)
  return { targetType, targetId: target?.id ?? null, resolvedPath }
}

export function sourceFolderPathFor(
  note: { parentFolderId: string | null },
  graph: Pick<WorkspaceResolveGraph, 'foldersById'>,
) {
  return note.parentFolderId ? folderPathFor(note.parentFolderId, graph.foldersById) : ''
}

function folderPathFor(
  folderId: string,
  byId: Map<string, { id: string; name: string; parentFolderId: string | null }>,
) {
  const segments: string[] = []
  let cursor: string | null = folderId
  const visited = new Set<string>()
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const folder = byId.get(cursor)
    if (!folder) {
      break
    }

    segments.unshift(folder.name)
    cursor = folder.parentFolderId
  }

  return segments.join('/')
}
