import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'

import { ReadFeedback } from '@/components/read-feedback'
import { WorkspaceSkeleton } from '@/features/workspace/page/skeleton'
import { useSidebarNotifications } from '@/features/workspace/sidebar/notifications'
import { useAppEvents } from '@/hooks/use-app-events'
import { signOut } from '@/lib/auth/session'
import { useDesktopHost } from '@/lib/desktop'
import { timePerf } from '@/lib/perf'
import { loadProfile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { listWorkspaces } from '@/lib/workspace/api'
import { SettingsNavigation } from './settings-navigation'
import { useSettingsNavigation } from './use-settings-navigation'

export function SettingsLayout() {
  const server = useDesktopHost()
  const notifications = useSidebarNotifications()
  const { data: currentUser } = useSuspenseQuery({
    queryKey: queryKeys.profile(),
    queryFn: loadProfile,
    refetchOnMount: false,
  })
  const pathname = useRouterState({ select: state => state.location.pathname })
  const workspacesQuery = useQuery({
    queryFn: () => timePerf('settings.query.workspaces', { source: 'layout' }, listWorkspaces),
    queryKey: queryKeys.workspaces(),
  })
  const { back, returningToApp, preload, preloadWorkspace } = useSettingsNavigation(
    currentUser.handle, workspacesQuery.data?.workspaces, pathname,
  )
  useAppEvents()

  if (returningToApp) return <WorkspaceSkeleton />

  return (
    <SettingsNavigation
      footer={{ account: { currentUser, onSignOut: () => void signOut('/login') }, notifications, server }}
      pathname={pathname}
      back={label => <a {...back}>{label}</a>}
      link={(to, label) => <Link to={to} onFocus={() => preload(to)} onMouseEnter={() => preload(to)}>{label}</Link>}
      workspaces={workspacesQuery.isPending ? undefined : workspacesQuery.data?.workspaces.filter(workspace => workspace.role) ?? []}
      workspaceError={workspacesQuery.error && pathname !== '/settings/workspaces' && <ReadFeedback query={workspacesQuery} />}
      workspaceLink={(workspaceId, label) => (
        <Link to="/settings/workspaces/$workspaceId" params={{ workspaceId }}
          onFocus={() => preloadWorkspace(workspaceId)}
          onMouseEnter={() => preloadWorkspace(workspaceId)}>{label}</Link>
      )}
    >
      <Outlet />
    </SettingsNavigation>
  )
}
