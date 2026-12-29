import { createFileRoute, lazyRouteComponent, notFound } from '@tanstack/react-router'
import type { WorkspaceTarget } from '@classy/contracts/navigation'

import { ErrorPage } from '@/features/app/error-page'
import { NotFoundContent } from '@/features/app/not-found-page'
import { preloadNote } from '@/features/workspace/page/note-loader'
import { WorkspaceSkeleton } from '@/features/workspace/page/skeleton'
import { markPerf, timePerf } from '@/lib/perf'
import { readRouteWorkspace, writeRouteWorkspace } from '@/lib/route-guard-cache'
import { resolveWorkspaceRoute } from '@/lib/workspace/functions'

const WorkspaceLayout = lazyRouteComponent(() => import('@/features/workspace/page/workspace-layout'), 'WorkspaceLayout')

function isMissingResourceError(error: unknown) {
  if (!error || typeof error !== 'object') return false
  if ('status' in error) return error.status === 404
  return 'message' in error && error.message === 'Workspace not found'
}

export const Route = createFileRoute('/_protected/$workspaceHandle')({
  codeSplitGroupings: [],
  beforeLoad: async ({ params, context, matches }) => {
    if (!context.session) return { workspace: null }
    void WorkspaceLayout.preload?.()
    if (matches.some(match => match.routeId === '/_protected/$workspaceHandle/notes/$noteId')) void preloadNote()
    try {
      const cachedWorkspace = readRouteWorkspace<WorkspaceTarget>(params.workspaceHandle)
      if (cachedWorkspace) {
        markPerf('workspace.route.resolve.cache-hit', { workspaceHandle: params.workspaceHandle })
        return { workspace: cachedWorkspace }
      }

      const workspace = await timePerf('workspace.route.resolve', { workspaceHandle: params.workspaceHandle }, () =>
        resolveWorkspaceRoute({
          data: { workspaceHandle: params.workspaceHandle },
        }),
      )

      writeRouteWorkspace(params.workspaceHandle, workspace)
      return { workspace }
    } catch (error) {
      if (isMissingResourceError(error)) {
        throw notFound()
      }

      throw error
    }
  },
  component: WorkspaceRoute,
  errorComponent: ErrorPage,
  notFoundComponent: WorkspaceNotFoundPage,
  pendingComponent: WorkspaceSkeleton,
  pendingMs: 0,
  pendingMinMs: 0,
})

function WorkspaceNotFoundPage() {
  return (
    <NotFoundContent
      description="This workspace does not exist, or you no longer have access to it."
      title="Workspace not found"
    />
  )
}

function WorkspaceRoute() {
  const { session, workspace } = Route.useRouteContext()
  if (!session || !workspace) return null
  return <WorkspaceLayout session={session} workspace={workspace} />
}
