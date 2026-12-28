// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { InvitePage } from '@/features/auth/invite-page'
import { useSidebarNotifications } from '@/features/workspace/sidebar/notifications'
import { fetchJson } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import { readRouteWorkspace, writeRouteWorkspace } from '@/lib/route-guard-cache'

vi.mock('@/lib/http', async original => ({ ...await original<typeof import('@/lib/http')>(), fetchJson: vi.fn() }))
vi.mock('@/lib/auth/client', () => ({ authClient: {}, signOut: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function openPage(component: () => React.JSX.Element, client = new QueryClient()) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const root = createRootRoute()
  const start = createRoute({ getParentRoute: () => root, path: '/start', component })
  const destination = createRoute({ getParentRoute: () => root, path: '$', component: () => <p>Destination</p> })
  const history = createMemoryHistory({ initialEntries: ['/start'] })
  const router = createRouter({ routeTree: root.addChildren([start, destination]), history })
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider><RouterProvider router={router} /></TooltipProvider>
    </QueryClientProvider>,
  )
  return history
}

it.each(['ready', 'confirm'])('opens a %s invitation in the router with fresh permissions', async status => {
  const destinationPath = '/team/notes/abc'
  writeRouteWorkspace('team', { role: 'guest' })
  vi.mocked(fetchJson).mockResolvedValueOnce({ status, destinationPath }).mockResolvedValueOnce({ destinationPath })
  const history = openPage(() => <InvitePage inviteId="123" />)
  if (status === 'confirm') fireEvent.click(await screen.findByRole('button', { name: 'Accept invitation' }))
  await screen.findByText('Destination')
  expect(history.location.href).toBe(destinationPath)
  expect(history.length).toBe(1)
  expect(readRouteWorkspace('team')).toBeNull()
})

it('uses client navigation when returning home from an unavailable invitation', async () => {
  vi.mocked(fetchJson).mockResolvedValueOnce({ status: 'unavailable' })
  const history = openPage(() => <InvitePage inviteId="expired" />)
  const home = await screen.findByRole('link', { name: 'Go home' })
  expect(fireEvent.click(home)).toBe(false)
  await waitFor(() => expect(history.location.href).toBe('/'))
})

it.each(['/~team/notes/abc?thread=xyz', '/settings/workspaces/abc#imports'])(
  'opens notification details at %s with the router and preserves native downloads',
  async actionUrl => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const close = vi.fn()
    const download = '/api/workspaces/abc/exports/123/content'
    const row = { title: 'Update', createdAt: new Date().toISOString(), readAt: new Date().toISOString() }
    client.setQueryData(queryKeys.notifications(), {
      notifications: [{ ...row, id: 'note', actionUrl }, { ...row, id: 'export', resourceType: 'export', actionUrl: download }],
      settings: [],
    })
    const history = openPage(() => useSidebarNotifications().render(close), client)
    const link = await screen.findByRole('link', { name: 'See details' })
    const file = screen.getByRole('link', { name: 'Download' })
    expect(file.getAttribute('href')).toBe(download)
    expect(file.hasAttribute('download')).toBe(true)
    expect(link.getAttribute('href')).toBe(actionUrl)
    expect(fireEvent.click(link)).toBe(false)
    await screen.findByText('Destination')
    expect(history.location.href).toBe(actionUrl)
    expect(close).toHaveBeenCalledOnce()
  },
)
