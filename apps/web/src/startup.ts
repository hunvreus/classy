import { getAccess } from './lib/auth/functions'
import { accountId } from './lib/offline/storage'
import { noteRoute } from './lib/workspace/functions'

// The session check can finish while React downloads. Warm only code here.
// The router still owns all profile, workspace and document requests.
let first: ReturnType<typeof getAccess> | undefined
if (typeof window !== 'undefined') {
  const note = noteRoute(location.pathname)
  const newBrowser = location.pathname === '/' && !accountId()
  if (note || newBrowser) {
    first = getAccess()
    void first.then(async access => {
      if (!('user' in access)) return
      if (note) {
        await Promise.all([
          import('./features/workspace/page/workspace-layout'),
          import('./features/workspace/page/note-content'),
        ])
      } else {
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
