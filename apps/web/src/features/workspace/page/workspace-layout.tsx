import { useEffect } from 'react'
import { useMatch, useNavigate, useParams, useRouterState } from '@tanstack/react-router'
import type { RouteSession, WorkspaceTarget } from '@classy/contracts/navigation'

import { replaceWorkspaceHandle, saveLastAppPath } from '@/lib/app-navigation'
import { deployment } from '@/lib/deployment'
import { measurePerf } from '@/lib/perf'
import { landingSearch } from '@/lib/workspace/landing'
import { RecentWriters, useRecentWriters } from '../editor/writer-scope'
import { Workspace } from './workspace'

export function WorkspaceLayout({ session, workspace }: { session: RouteSession; workspace: WorkspaceTarget }) {
  const navigate = useNavigate()
  const { workspaceHandle } = useParams({ from: '/_protected/$workspaceHandle' })
  const href = useRouterState({ select: state => state.location.href })
  const noteId = useMatch({
    from: '/_protected/$workspaceHandle/notes/$noteId', shouldThrow: false, select: match => match.params.noteId,
  })
  const writers = useRecentWriters(session.user.id, workspace.id, !!noteId)
  const folderId = useMatch({
    from: '/_protected/$workspaceHandle/folders/$folderId', shouldThrow: false, select: match => match.params.folderId,
  })
  const fileId = useMatch({
    from: '/_protected/$workspaceHandle/files/$fileId', shouldThrow: false, select: match => match.params.fileId,
  })
  const trashView = Boolean(useMatch({ from: '/_protected/$workspaceHandle/trash', shouldThrow: false }))

  useEffect(() => {
    // A previous workspace can remain mounted while the next route loads.
    const canonical = replaceWorkspaceHandle(href, workspaceHandle, workspace.handle)
    if (!canonical) return
    if (workspaceHandle !== workspace.handle) {
      void navigate({ href: canonical, replace: true })
      return
    }
    saveLastAppPath(href)
    measurePerf('workspace.app-route-committed', 'settings.back-to-app', { href })
  }, [href, navigate, workspace.handle, workspaceHandle])

  useEffect(() => {
    if (noteId) measurePerf('workspace.note.route-committed', 'workspace.note.select', { noteId })
  }, [noteId])

  return (
    <RecentWriters.Provider value={writers}>
      {deployment.Workspace && <deployment.Workspace placement="workspace" workspaceId={workspace.id} />}
      <Workspace
        fileId={fileId}
        folderId={folderId}
        noteId={noteId}
        trashView={trashView}
        user={session.user}
        workspaceHandle={workspace.handle}
        workspaceId={workspace.id}
        onSelectNotePath={(noteId, options) => {
          return navigate({
            to: noteId ? '/$workspaceHandle/notes/$noteId' : '/$workspaceHandle',
            params: noteId
              ? { workspaceHandle: workspace.handle, noteId }
              : { workspaceHandle: workspace.handle },
            search: options?.replace ? landingSearch : undefined,
            replace: options?.replace,
          })
        }}
        onSelectWorkspacePath={(path, options) => {
          void navigate({ href: path, replace: options?.replace })
        }}
      />
    </RecentWriters.Provider>
  )
}
