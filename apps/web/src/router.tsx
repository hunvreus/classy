import { takeInitialAccess } from './startup'
import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { getAccess } from './lib/auth/functions'
import { createQueryClient } from './lib/query'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // Share the first check through redirects, never across completed navigations.
  let starting = true
  let first = takeInitialAccess()
  const router = createTanStackRouter({
    routeTree,
    context: {
      queryClient: createQueryClient(),
      access: () => starting ? (first ??= getAccess()) : getAccess(),
    },
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 30_000,
  })
  const unsubscribe = router.subscribe('onResolved', () => {
    starting = false
    first = undefined
    unsubscribe()
  })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
