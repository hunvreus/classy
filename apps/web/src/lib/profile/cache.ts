import type { QueryClient } from '@tanstack/react-query'
import { replaceLastAppPathWorkspaceHandle, replaceWorkspaceHandle } from '@/lib/app-navigation'
import { queryKeys } from '@/lib/query'
import { clearRouteWorkspace } from '@/lib/route-guard-cache'
import type { Profile } from './api'

// A personal workspace and its owner share a handle. Update navigation at
// the same time as the profile, before onboarding or settings redirects.
export function cacheProfile(client: QueryClient, next: Profile, returnHref?: string) {
  const key = queryKeys.profile()
  const previous = client.getQueryData<Profile>(key)?.handle
  client.setQueryData(key, next)
  if (!previous || !next.handle || previous === next.handle) return returnHref
  clearRouteWorkspace(previous)
  clearRouteWorkspace(next.handle)
  replaceLastAppPathWorkspaceHandle(previous, next.handle)
  void client.invalidateQueries({ queryKey: queryKeys.workspaces() })
  void client.invalidateQueries({
    predicate: ({ queryKey: [kind] }) => kind === 'workspaceView' || kind === 'workspaceSettings',
  })
  return replaceWorkspaceHandle(returnHref ?? null, previous, next.handle) ?? returnHref
}
