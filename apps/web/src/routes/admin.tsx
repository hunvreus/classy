import { createFileRoute, notFound, redirect } from '@tanstack/react-router'

import { AdminPage } from '@/features/admin/admin-page'
import { ErrorPage } from '@/features/app/error-page'
import { canAccessAdminRoute } from '@/lib/admin/functions'
import { getSession } from '@/lib/auth/functions'

function getRedirectTarget(location: { pathname: string; searchStr: string; hash: string }) {
  return `${location.pathname}${location.searchStr}${location.hash}` || '/'
}

export const Route = createFileRoute('/admin')({
  beforeLoad: async ({ location }) => {
    const session = await getSession()

    if (!session) {
      throw redirect({
        to: '/login',
        search: {
          redirect: getRedirectTarget(location),
        },
      })
    }

    if (!await canAccessAdminRoute()) {
      throw notFound()
    }

    return { session }
  },
  component: AdminRoute,
  errorComponent: ErrorPage,
})

function AdminRoute() {
  const { session } = Route.useRouteContext()
  return <AdminPage currentUserId={session.user.id} />
}
