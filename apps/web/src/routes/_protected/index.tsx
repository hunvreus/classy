import { landingHref, landingSearch } from '@/lib/workspace/landing'
import { createFileRoute, redirect } from '@tanstack/react-router'

import { timePerf } from '@/lib/perf'
import { writeRouteWorkspace } from '@/lib/route-guard-cache'
import { getDefaultWorkspaceRoute } from '@/lib/workspace/functions'

export const Route = createFileRoute('/_protected/')({
  validateSearch: landingSearch,
  beforeLoad: async ({ search }) => {
    const data = await timePerf('workspace.root.default-route', undefined, () => getDefaultWorkspaceRoute())
    if (data.target) writeRouteWorkspace(data.target.handle, data.target)

    throw redirect({
      href: landingHref(data.href, search),
      replace: true,
    })
  },
})
