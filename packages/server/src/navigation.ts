import type { RouteSession } from '@classy/contracts/navigation'
import type { UserConfig } from '@/lib/user/config'
import { getProfileForUser, profileFromUser } from '@/server/profile/service'
import { getDefaultWorkspaceRouteForUser, resolveWorkspaceHandleForUser } from '@/server/workspace/view'

async function target(userId: string, requested: string) {
  const { id, handle } = await resolveWorkspaceHandleForUser(userId, requested)
  return { requested, target: { id, handle } }
}

// Only warm the requested route, after authentication. A failed lookup must
// leave the normal route loader in charge of errors and permission changes.
export async function initialNavigation(user: RouteSession['user'], config: UserConfig | null | undefined, hint: string) {
  const handle = hint.match(/^note\/([\w-]{1,128})$/)?.[1]
  if (hint !== 'home' && !handle) return
  const account = config ? profileFromUser(user, config) : getProfileForUser(user.id)
  const [profile, destination] = await Promise.all([
    account.catch(() => undefined),
    handle
      ? target(user.id, handle).then(workspace => ({ workspace })).catch(() => undefined)
      : getDefaultWorkspaceRouteForUser(user.id).then(landing => ({ landing })).catch(() => undefined),
  ])
  return { profile, ...destination }
}
