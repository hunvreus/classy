import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import type { RouteSession } from '@classy/contracts/navigation'

import { ErrorPage } from '@/features/app/error-page'
import { NotFoundPage } from '@/features/app/not-found-page'
import { OnboardingProvider } from '@/features/onboarding/onboarding-provider'
import { PublicNotePage } from '@/features/workspace/public-note-page'
import { loadPublicNote } from '@/lib/workspace/functions'
import { loadProfile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { markPerf, timePerf } from '@/lib/perf'
import { readRouteSession, writeRouteSession } from '@/lib/route-guard-cache'

export const Route = createFileRoute('/_protected')({
  // Public notes render here without loading the signed-in workspace.
  codeSplitGroupings: [],
  beforeLoad: async ({ location, context }) => {
    const cachedSession = readRouteSession<RouteSession>()
    if (cachedSession) {
      markPerf('route.protected.session.cache-hit', { pathname: location.pathname })
      return { session: cachedSession, publicNote: null }
    }

    const session = await timePerf('route.protected.session', { pathname: location.pathname }, context.access)

    if ('methods' in session) {
      const note = await loadPublicNote(location.pathname)
      if (note) return { session: null, publicNote: { note, redirect: location.href } }
      throw redirect({
        to: '/login',
        search: {
          redirect: location.href,
        },
      })
    }

    writeRouteSession(session)
    void context.queryClient.prefetchQuery({ queryKey: queryKeys.profile(), queryFn: loadProfile })
    return { session, publicNote: null }
  },
  component: ProtectedLayout,
  errorComponent: ErrorPage,
  notFoundComponent: NotFoundPage,
})

function ProtectedLayout() {
  const { publicNote } = Route.useRouteContext()
  if (publicNote) return <PublicNotePage {...publicNote} />
  return (
    <OnboardingProvider>
      <Outlet />
    </OnboardingProvider>
  )
}
