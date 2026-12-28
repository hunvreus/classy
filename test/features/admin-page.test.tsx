// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AdminPage } from '@/features/admin/admin-page'

const api = vi.hoisted(() => ({
  listAdminUsers: vi.fn(),
  listAdminWorkspaces: vi.fn(),
  listAdminAuditEvents: vi.fn(),
  setAdminUserSuspended: vi.fn(),
  setAdminWorkspaceSuspended: vi.fn(),
}))
vi.mock('@/lib/admin/api', () => api)
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))

const createdAt = '2026-10-01T00:00:00Z'
const user = { createdAt, name: 'Sam', email: 'sam@example.org', defaultWorkspaceId: 'home' }

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><AdminPage currentUserId="self" /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listAdminUsers.mockResolvedValue({ users: [
    { ...user, id: 'self' }, { ...user, id: 'admin', isSuperadmin: true }, { ...user, id: 'other' },
  ] })
  api.listAdminWorkspaces.mockResolvedValue({ workspaces: [
    { createdAt, id: 'protected', name: 'Protected', isProtectedSuperadminDefault: true },
    { createdAt, id: 'normal', name: 'Normal', suspendedAt: createdAt },
  ] })
  api.listAdminAuditEvents.mockResolvedValue({ events: [] })
})
afterEach(cleanup)

it('protects self and superadmins and scopes default workspace suspension to the selected user', async () => {
  renderPage()
  const actions = await screen.findAllByRole<HTMLButtonElement>('button', { name: 'Suspend' })
  expect(actions.map(button => button.disabled)).toEqual([true, true, false])
  fireEvent.click(actions[2])
  const dialog = within(await screen.findByRole('alertdialog'))
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: '  Violated terms  ' } })
  fireEvent.click(dialog.getByRole('checkbox'))
  fireEvent.click(dialog.getByRole('button', { name: 'Suspend' }))
  await waitFor(() => expect(api.setAdminUserSuspended).toHaveBeenCalledWith('other', {
    reason: 'Violated terms', suspendDefaultWorkspace: true, suspended: true,
  }))
  expect(api.setAdminWorkspaceSuspended).not.toHaveBeenCalled()
})

it('guards protected workspaces and restores only the chosen workspace', async () => {
  renderPage()
  fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }))
  const action = await screen.findByRole('button', { name: 'Unsuspend' })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Suspend' }).disabled).toBe(true)
  fireEvent.click(action)
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.queryByRole('checkbox')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: 'Unsuspend' }))
  await waitFor(() => expect(api.setAdminWorkspaceSuspended).toHaveBeenCalledWith('normal', {
    reason: null, suspended: false,
  }))
  expect(api.setAdminUserSuspended).not.toHaveBeenCalled()
})

it('keeps the log columns during loading, handles empty filters and retries a failed search', async () => {
  api.listAdminAuditEvents.mockRejectedValueOnce(new Error('Temporarily offline'))
  renderPage()
  fireEvent.click(screen.getByRole('button', { name: 'Logs' }))
  const columns = screen.getAllByRole('columnheader').map(cell => cell.textContent)
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await screen.findByText('No logs yet')
  fireEvent.change(screen.getByPlaceholderText('Search logs'), { target: { value: '   sample   ' } })
  const empty = await screen.findByText('No matching logs')
  expect(api.listAdminAuditEvents).toHaveBeenLastCalledWith('sample')
  expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(columns)
  expect(empty.closest('td')?.colSpan).toBe(columns.length)
})
