import { createFileRoute, redirect } from '@tanstack/react-router'

import { ErrorPage } from '@/features/app/error-page'
import { SignInPage } from '@/features/auth/sign-in-page'
import { parseAuthMethods } from '@/lib/auth/config'
import { normalizeRedirectTarget } from '@/lib/auth/redirect'

export const Route = createFileRoute('/login')({
  // Avoid a second script request on the signed-out redirect.
  codeSplitGroupings: [],
  validateSearch: (search: Record<string, unknown>) => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  beforeLoad: async ({ search, context }) => {
    const access = await context.access()

    if ('user' in access) {
      throw redirect({
        href: normalizeRedirectTarget(search.redirect),
      })
    }
    return { methods: parseAuthMethods(access.methods) }
  },
  component: LoginRoute,
  errorComponent: ErrorPage,
})

function LoginRoute() {
  const { methods } = Route.useRouteContext()
  const { redirect } = Route.useSearch()
  return <SignInPage methods={methods} redirect={redirect} />
}
