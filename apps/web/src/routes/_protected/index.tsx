import { landingHref, landingSearch } from '@/lib/workspace/landing'
import { createFileRoute, redirect } from '@tanstack/react-router'

import { timePerf } from '@/lib/perf'
import { loadProfile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { writeRouteWorkspace } from '@/lib/route-guard-cache'
import { getDefaultWorkspaceRoute } from '@/lib/workspace/functions'

export const Route = createFileRoute('/_protected/')({
  validateSearch: landingSearch,
  beforeLoad: async ({ context, search }) => {
    const [data, profile] = await Promise.all([
      context.landing ?? timePerf('workspace.root.default-route', undefined, getDefaultWorkspaceRoute),
      context.queryClient.ensureQueryData({ queryKey: queryKeys.profile(), queryFn: loadProfile }),
    ])
    if (data.target) writeRouteWorkspace(data.target.handle, data.target)

    const href = landingHref(data.href, search)
    if (!profile.config.onboarding?.completedAt) {
      throw redirect({ to: '/onboarding', search: { redirect: href }, replace: true })
    }
    throw redirect({ href, replace: true })
  },
})
