// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OnboardingProvider } from '@/features/onboarding/onboarding-provider'
import { queryKeys } from '@/lib/query'
import { loadProfile, type Profile } from '@/lib/profile/api'

const navigate = vi.fn()
type RouteState = {
  location: { pathname: string, searchStr: string, hash: string }
  matches: { routeId: string }[]
}
const route: RouteState = {
  location: { pathname: '/notes', searchStr: '?view=list', hash: 'section' },
  matches: [],
}
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (state: RouteState) => unknown }) => select(route),
}))
vi.mock('@/lib/profile/api', () => ({ loadProfile: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  route.location.pathname = '/notes'
  route.matches = []
})

function setup(completedAt?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  const profile: Profile = {
    id: 'user_1', name: 'User', email: 'user@example.com', handle: null, image: null,
    identities: [], config: { onboarding: { completedAt } },
  }
  client.setQueryData(queryKeys.profile(), profile)
  render(<QueryClientProvider client={client}>
    <OnboardingProvider><div>App content</div></OnboardingProvider>
  </QueryClientProvider>)
  return { client, profile }
}

describe('onboarding profile gate', () => {
  it.each(['/_protected/settings', '/_protected/$workspaceHandle'])('keeps the %s skeleton while checking the profile', routeId => {
    route.matches = [{ routeId }]
    vi.mocked(loadProfile).mockImplementationOnce(() => new Promise(() => {}))
    const client = new QueryClient()
    const { container } = render(<QueryClientProvider client={client}>
      <OnboardingProvider><div>App content</div></OnboardingProvider>
    </QueryClientProvider>)
    expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy()
    expect(screen.queryByText('App content')).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps a visible startup message until setup can render', async () => {
    route.location.pathname = '/onboarding'
    route.matches = [{ routeId: '/_protected/onboarding' }]
    vi.mocked(loadProfile).mockImplementationOnce(() => new Promise(() => {}))
    const client = new QueryClient()
    render(<QueryClientProvider client={client}>
      <OnboardingProvider><div>App content</div></OnboardingProvider>
    </QueryClientProvider>)
    expect(screen.getByRole('status').textContent).toBe('Loading Classy…')
    act(() => { client.setQueryData(queryKeys.profile(), { config: {} }) })
    await screen.findByText('App content')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('uses an already cached completed profile without another request', () => {
    setup('2026-09-30T00:00:00Z')
    expect(screen.getByText('App content')).toBeTruthy()
    expect(loadProfile).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('redirects an incomplete profile and preserves the destination', async () => {
    setup()
    expect(screen.queryByText('App content')).toBeNull()
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({
      replace: true, to: '/onboarding', search: { redirect: '/notes?view=list#section' },
    }))
    expect(loadProfile).not.toHaveBeenCalled()
  })

  it('keeps the old workspace hidden while the onboarding route loads', () => {
    route.location.pathname = '/onboarding'
    route.matches = [{ routeId: '/_protected/$workspaceHandle' }]
    setup()
    expect(screen.queryByText('App content')).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('shows setup once the onboarding route matches', () => {
    route.location.pathname = '/onboarding'
    route.matches = [{ routeId: '/_protected/onboarding' }]
    setup()
    expect(screen.getByText('App content')).toBeTruthy()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('releases the gate immediately when finishing or skipping updates the profile cache', async () => {
    const { client, profile } = setup()
    act(() => {
      client.setQueryData(queryKeys.profile(), {
        ...profile, config: { onboarding: { completedAt: '2026-09-30T00:00:00Z' } },
      })
    })
    await waitFor(() => expect(screen.getByText('App content')).toBeTruthy())
    expect(loadProfile).not.toHaveBeenCalled()
  })
})
