import { getAccess } from './lib/auth/functions'
import { noteRoute } from './lib/workspace/functions'

// The initial request can finish while React downloads. Warm code for the
// authorized destination. The router still owns document requests.
let first: ReturnType<typeof getAccess> | undefined
if (typeof window !== 'undefined') {
  const note = noteRoute(location.pathname)
  if (note || location.pathname === '/') {
    first = getAccess()
    void first.then(async access => {
      if (!('user' in access)) return
      if (note || (access.profile?.config.onboarding?.completedAt && access.landing && noteRoute(access.landing.href))) {
        await Promise.all([
          import('./features/workspace/page/workspace-layout'),
          import('./features/workspace/page/note-content'),
        ])
      } else if (access.profile && !access.profile.config.onboarding?.completedAt) {
        await import('./features/onboarding/onboarding-page')
      }
    }).catch(() => { /* The router handles session and module errors. */ })
  }
}

export function takeInitialAccess() {
  const check = first
  first = undefined
  return check
}
