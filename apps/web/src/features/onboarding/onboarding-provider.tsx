import { useQuery } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect } from 'react'

import { StartupStatus } from '@/features/app/startup-status'
import { SettingsSkeleton } from '@/features/settings/settings-skeleton'
import { WorkspaceSkeleton } from '@/features/workspace/page/skeleton'
import { loadProfile } from '@/lib/profile/api'
import { onboardingRedirectHref } from '@/lib/onboarding/navigation'
import { queryKeys } from '@/lib/query'

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const location = useRouterState({
    select: (state) => ({
      // The target URL can change before the previous outlet finishes unmounting.
      settingsMatched: state.matches.some(match => match.routeId === '/_protected/settings'),
      workspaceMatched: state.matches.some(match => match.routeId === '/_protected/$workspaceHandle'),
      onboardingMatched: state.matches.some((match) => match.routeId === '/_protected/onboarding'),
      hash: state.location.hash,
      pathname: state.location.pathname,
      searchStr: state.location.searchStr,
    }),
  })
  const statusQuery = useQuery({
    queryFn: loadProfile,
    queryKey: queryKeys.profile(),
  })
  const status = statusQuery.data ?? null
  const needsOnboarding = Boolean(status && !status.config.onboarding?.completedAt)
  const onOnboardingRoute = location.pathname === '/onboarding'

  useEffect(() => {
    if (!needsOnboarding || onOnboardingRoute) {
      return
    }

    const redirect = onboardingRedirectHref(location)
    void navigate({
      replace: true,
      search: { redirect },
      to: '/onboarding',
    })
  }, [location.hash, location.pathname, location.searchStr, navigate, needsOnboarding, onOnboardingRoute])

  if (statusQuery.error) {
    throw statusQuery.error
  }

  if (statusQuery.isPending && !onOnboardingRoute) {
    if (location.settingsMatched) return <SettingsSkeleton />
    if (location.workspaceMatched) return <WorkspaceSkeleton />
  }

  if (statusQuery.isPending || (needsOnboarding && !location.onboardingMatched)) {
    return <StartupStatus />
  }

  return children
}
