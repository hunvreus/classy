import { Outlet, createRootRouteWithContext } from '@tanstack/react-router'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'

import { ThemeProvider } from '@/components/theme-provider'
import { ErrorPage } from '@/features/app/error-page'
import { NotFoundPage } from '@/features/app/not-found-page'
import { Toaster } from '@/components/ui/sonner'
import type { getAccess } from '@/lib/auth/functions'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient, access: typeof getAccess }>()({
  component: RootComponent,
  errorComponent: ErrorPage,
  notFoundComponent: NotFoundPage,
})

function RootComponent() {
  const { queryClient } = Route.useRouteContext()
  return (
    <ThemeProvider>
      <Toaster />
      <QueryClientProvider client={queryClient}>
        <Outlet />
      </QueryClientProvider>
    </ThemeProvider>
  )
}
