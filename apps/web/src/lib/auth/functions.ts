import type { DefaultLanding, RouteSession, WorkspaceTarget } from '@classy/contracts/navigation'
import type { Profile } from '@/lib/profile/api'
import { remember } from '@/lib/offline/cache'
import { fetchJson } from '@/lib/http'
import { parseAuthMethods, type AuthMethods } from './config'

type Start = RouteSession & {
  profile?: Profile
  landing?: DefaultLanding
  workspace?: { requested: string; target: WorkspaceTarget }
}

export async function getAccess() {
  const browser = typeof window !== 'undefined' ? window as Window & { classyStart?: Promise<Response> } : undefined
  const request = browser?.classyStart
  if (browser) delete browser.classyStart
  const access = await fetchJson<Start | { methods: AuthMethods }>('/api/navigation/start', undefined, request)
  if ('user' in access) {
    const { user, profile, landing, workspace } = access
    // Maintain the same separate offline entries as ordinary route loads.
    if (profile?.id === user.id) void remember('/api/user', profile, user.id).catch(() => undefined)
    if (landing) void remember('/api/navigation/default', landing, user.id).catch(() => undefined)
    const target = workspace?.target ?? landing?.target
    if (target) {
      const key = encodeURIComponent(workspace?.requested ?? target.handle)
      void remember('/api/navigation/workspaces/' + key, target, user.id).catch(() => undefined)
    }
  }
  return access
}

export function getSession() {
  return fetchJson<RouteSession | null>('/api/navigation/session')
}

export function getConfiguredAuthMethods() {
  return fetchJson<unknown>('/api/navigation/auth-methods').then(parseAuthMethods)
}
