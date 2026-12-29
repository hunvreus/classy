import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router'

import { normalizeRedirectTarget } from '@/lib/auth/redirect'

const OnboardingPage = lazyRouteComponent(() => import('@/features/onboarding/onboarding-page'), 'OnboardingPage')

export const Route = createFileRoute('/_protected/onboarding')({
  codeSplitGroupings: [],
  loader: () => OnboardingPage.preload?.(),
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  component: OnboardingRoute,
})

function OnboardingRoute() {
  const { session } = Route.useRouteContext()
  const { redirect } = Route.useSearch()
  if (!session) return null
  const returnHref = normalizeRedirectTarget(redirect)

  return (
    <OnboardingPage
      returnHref={returnHref === '/onboarding' ? '/' : returnHref}
    />
  )
}
