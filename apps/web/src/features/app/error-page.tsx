import { Link, useRouter } from '@tanstack/react-router'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { SignInStartup } from '@/features/auth/sign-in'
import { desktop, useDesktopHost } from '@/lib/desktop'
import { getHttpErrorDisplay } from '@/lib/http'

type ErrorPageProps = {
  error: unknown
  reset?: () => void
}

export function ErrorPage({ error, reset }: ErrorPageProps) {
  const router = useRouter()
  const [reloading, setReloading] = useState(false)
  const server = useDesktopHost()
  const local = desktop()?.classyLocal
  if (server && local && (location.pathname === '/login' || location.pathname === '/')) {
    return (
      <SignInStartup
        server={server}
        local={local}
        status={reloading ? 'loading' : 'failed'}
        retry={() => { setReloading(true); location.reload() }}
      />
    )
  }

  const display = getHttpErrorDisplay(error)
  const retry = () => {
    reset?.()
    void router.invalidate()
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-12">
      <Empty className="max-w-md px-0 [overflow-wrap:anywhere]">
        <EmptyHeader>
          <EmptyTitle aria-level={1} role="heading">{display.title}</EmptyTitle>
          <EmptyDescription>
            {display.description}
            {display.requestId ? ` Request ID: ${display.requestId}` : null}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center gap-2">
          {reset && display.retryable ? (
            <Button size="sm" type="button" onClick={retry}>
              Try again
            </Button>
          ) : null}
          <Button size="sm" asChild type="button" variant={reset && display.retryable ? 'outline' : 'default'}>
            <Link to="/">Go home</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  )
}
