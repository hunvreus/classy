import { createFileRoute } from '@tanstack/react-router'

import { OnboardingPage } from '@/features/onboarding/onboarding-page'
import { normalizeRedirectTarget } from '@/lib/auth/redirect'

export const Route = createFileRoute('/_protected/onboarding')({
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
