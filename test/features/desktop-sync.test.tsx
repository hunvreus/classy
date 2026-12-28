// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Drive, ServerConnections } from '../../apps/desktop/tauri/ui/drive'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../apps/desktop/tauri/ui/ipc', () => ({ invoke }))
afterEach(() => {
  cleanup()
  invoke.mockReset()
})

const origin = 'https://example.org'
const entry = { device: 'd', workspace: 'a', owner: 'me', mode: 'local', label: 'Old project', folder: '/project' }
const status = { config: { origin, folders: [entry] }, states: { d: 'Stopped' }, retryable: [], issues: {} }

function show(view: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}>{view}</QueryClientProvider>)
}

it('lets the owner disconnect an existing folder even after losing workspace membership', async () => {
  invoke.mockImplementation(async (_, action) => action === 'status' ? status : { user: 'me', items: [] })
  show(<Drive workspace="a" close={vi.fn()} />)
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('settings', 'status'))
  expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeDefined()
})

it('hides connections for another account in workspace settings', async () => {
  invoke.mockImplementation(async (_, action) => action === 'status' ? status : { user: 'other', items: [] })
  show(<Drive workspace="a" close={vi.fn()} />)
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
  expect(screen.queryByText(/Old project/)).toBeNull()
})

it('requires separate confirmation for local removal when the server is unreachable', async () => {
  invoke.mockImplementation(async (_, action) => {
    if (action === 'status') return status
    if (action === 'disconnect') throw new Error('Server unavailable')
    return { ...status, config: { origin, folders: [] } }
  })
  show(<ServerConnections />)
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Server unavailable')
  expect(invoke).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect locally' }))
  const confirm = within(screen.getByRole('alertdialog'))
  expect(confirm.getByText(/server grant may remain active/)).toBeDefined()
  fireEvent.click(confirm.getByRole('button', { name: 'Disconnect locally' }))
  await waitFor(() => expect(screen.queryByText('Old project')).toBeNull())
  expect(invoke).toHaveBeenLastCalledWith('settings', 'disconnectLocal', { device: 'd', origin })
})
