import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { clearRouteWorkspace } from '@/lib/route-guard-cache'
import { Loader2 as LoaderCircle } from '@/components/icons'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

import { SignInPage } from '@/features/auth/sign-in-page'
import type { AuthMethods } from '@/lib/auth/config'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { ErrorPage } from '@/features/app/error-page'
import { fetchJson, getHttpErrorDisplay, HttpError } from '@/lib/http'
import { signOut } from '@/lib/auth/session'

type InviteState =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  | { status: 'unavailable' }
  | { status: 'wrong_account' }
  | { status: 'confirm'; destinationPath: string }
  | { status: 'ready'; destinationPath: string }
  | {
      status: 'sign_in'
      methods: AuthMethods
      maskedEmail: string
    }

type InvitePageProps = {
  inviteId: string
}

export function InvitePage({ inviteId }: InvitePageProps) {
  const [state, setState] = useState<InviteState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function loadInvite() {
      setState({ status: 'loading' })
      try {
        const next = await fetchJson<InviteState>(`/api/invites/${inviteId}`)
        if (!cancelled) {
          setState(next)
        }
      } catch (error) {
        if (!cancelled) {
          setState(error instanceof HttpError && [403, 404, 410].includes(error.status)
            ? { status: 'unavailable' }
            : { status: 'failed', error })
        }
      }
    }

    void loadInvite()

    return () => {
      cancelled = true
    }
  }, [inviteId, attempt])

  async function accept() {
    setPending(true)
    try {
      const result = await fetchJson<{ destinationPath: string }>(`/api/invites/${inviteId}`, { method: 'POST' })
      setState({ status: 'ready', destinationPath: result.destinationPath })
    } catch (error) {
      if (error instanceof HttpError && [403, 404, 410].includes(error.status)) {
        setAttempt(value => value + 1)
      } else {
        toast.error(error instanceof HttpError && error.status === 409 ? error.message : getHttpErrorDisplay(error).description)
      }
    } finally {
      setPending(false)
    }
  }

  if (state.status === 'loading' || state.status === 'ready') {
    return (
      <InviteShell>
        {state.status === 'ready' && <OpenInvitation path={state.destinationPath} />}
        <LoaderCircle role="status" aria-label="Loading invite" className="size-5 animate-spin text-muted-foreground" />
      </InviteShell>
    )
  }

  if (state.status === 'failed') {
    return <ErrorPage error={state.error} reset={() => setAttempt(value => value + 1)} />
  }

  if (state.status === 'unavailable') {
    return (
      <InviteShell>
        <Empty>
          <EmptyHeader>
            <EmptyTitle aria-level={1} role="heading">Invite unavailable</EmptyTitle>
            <EmptyDescription>This invite is no longer available.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center gap-2">
            <Button size="sm" asChild variant="outline">
              <Link to="/">Go home</Link>
            </Button>
          </EmptyContent>
        </Empty>
      </InviteShell>
    )
  }

  if (state.status === 'wrong_account') {
    return (
      <InviteShell>
        <Empty>
          <EmptyHeader>
            <EmptyTitle aria-level={1} role="heading">Wrong account</EmptyTitle>
            <EmptyDescription>This invite was sent to another account.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                void signOut(window.location.href)
              }}
            >
              Sign out
            </Button>
            <Button size="sm" asChild variant="outline">
              <Link to="/">Go home</Link>
            </Button>
          </EmptyContent>
        </Empty>
      </InviteShell>
    )
  }

  if (state.status === 'confirm') {
    return (
      <InviteShell>
        <Button disabled={pending} onClick={() => void accept()}>Accept invitation</Button>
      </InviteShell>
    )
  }
  return (
    <SignInPage
      methods={state.methods}
      inviteEmail={state.maskedEmail}
      redirect={`/invites/${encodeURIComponent(inviteId)}`}
    />
  )
}

function InviteShell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-sidebar px-6 py-10">
      {children}
    </main>
  )
}

// The previous workspace data may predate the newly granted access.
function OpenInvitation({ path }: { path: string }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  useEffect(() => {
    clearRouteWorkspace(path.split('/')[1])
    void client.invalidateQueries({ refetchType: 'none' })
    void navigate({ href: path, replace: true })
  }, [client, navigate, path])
  return null
}
