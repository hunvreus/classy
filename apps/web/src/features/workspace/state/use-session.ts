import { useRouteNote } from '@/features/workspace/editor/use-route-note'
import { useWorkspaceTree } from '@/features/workspace/state/use-tree'

type Options = {
  folderId?: string
  noteId?: string
  onSelectNotePath?: (noteId: string | null, options?: { replace?: boolean }) => void
  onSelectWorkspacePath?: (path: string, options?: { replace?: boolean }) => void
  suppressAutoNoteRedirect?: boolean
  workspaceHandle?: string
  workspaceId?: string
}

export function useWorkspaceSession({ folderId, noteId, onSelectNotePath, onSelectWorkspacePath, suppressAutoNoteRedirect = false, workspaceHandle, workspaceId }: Options) {
  const tree = useWorkspaceTree({ noteId, onSelectWorkspacePath, workspaceId })
  const route = useRouteNote({
    data: tree.data,
    folderId,
    loading: tree.loading,
    noteId,
    onSelectNotePath,
    setExpandedFolders: tree.setExpandedFolders,
    suppressAutoNoteRedirect,
    workspaceHandle,
    workspaceId,
  })

  return {
    ...tree,
    ...route,
  }
}
