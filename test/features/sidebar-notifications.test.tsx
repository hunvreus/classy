// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSidebarNotifications } from '@/features/workspace/sidebar/notifications'
import { listNotifications, markNotificationsRead } from '@/lib/notifications/api'
import { queryKeys } from '@/lib/query'

vi.mock('@/lib/notifications/api', () => ({
  listNotifications: vi.fn(),
  markNotificationsRead: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
})

function sidebar(client: QueryClient) {
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    )
  }
  const { result } = renderHook(useSidebarNotifications, { wrapper })
  return {
    open: () => render(result.current.render(vi.fn()), { wrapper }),
    unread: () => result.current.unread,
  }
}

it('shows a retry when the inbox request failed before the user opened the menu', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.mocked(listNotifications)
    .mockRejectedValueOnce(new Error('Private diagnostic'))
    .mockResolvedValueOnce({ notifications: [], settings: [] })
  const menu = sidebar(client)
  await waitFor(() => expect(client.getQueryState(queryKeys.notifications())?.status).toBe('error'))
  menu.open()
  expect(screen.getByRole('alert').textContent).not.toContain('Private diagnostic')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByText('No notifications')
  expect(listNotifications).toHaveBeenCalledTimes(2)
  expect(menu.unread()).toBe(false)
})

it('starts the three-second read timer only inside the inbox and cancels it on close', async () => {
  vi.useFakeTimers()
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(queryKeys.notifications(), {
    notifications: [{ id: 'one', title: 'New comment', createdAt: new Date().toISOString(), readAt: null }],
    settings: [],
  })
  vi.mocked(markNotificationsRead).mockResolvedValue({ ok: true })
  vi.mocked(listNotifications).mockResolvedValue({ notifications: [], settings: [] })
  const menu = sidebar(client)
  expect(menu.unread()).toBe(true)
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  await tick(4000)
  const first = menu.open()
  await tick(2999)
  first.unmount()
  await tick(4000)
  expect(markNotificationsRead).not.toHaveBeenCalled()
  menu.open()
  await tick(3001)
  expect(markNotificationsRead).toHaveBeenCalledOnce()
  expect(vi.mocked(markNotificationsRead).mock.calls[0][0]).toEqual(['one'])
  expect(menu.unread()).toBe(false)
})
