import { landingHref, landingSearch } from '@/lib/workspace/landing'
import { createFileRoute, redirect } from '@tanstack/react-router'

import { getWorkspaceLandingRoute } from '@/lib/workspace/functions'

export const Route = createFileRoute('/_protected/$workspaceHandle/')({
  validateSearch: landingSearch,
  beforeLoad: async ({ context, search }) => {
    if (!context.workspace) return
    const route = await getWorkspaceLandingRoute({
      data: { workspaceId: context.workspace.id },
    })

    if (route) {
      throw redirect({
        href: landingHref(route.href, search),
        replace: true,
      })
    }
  },
  component: WorkspaceIndexPage,
})

function WorkspaceIndexPage() {
  // Marker route: the persistent workspace shell handles default note selection.
  return null
}
