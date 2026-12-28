// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PersonalAgents } from '@/features/agents/personal-agents'
import {
  createPersonalAgent,
  listPersonalAgents,
  revokePersonalAgent,
  type PersonalAgent,
} from '@/lib/agents/api'

vi.mock('@/lib/agents/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/agents/api')>('@/lib/agents/api')),
  createPersonalAgent: vi.fn(),
  listPersonalAgents: vi.fn(),
  revokePersonalAgent: vi.fn(),
}))
vi.mock('@/lib/workspace/settings-api', () => ({ listWorkspaces: async () => ({ workspaces: [] }) }))
const agent: PersonalAgent = {
  id: 'personal_1',
  access: 'view',
  selectedWorkspaces: null,
  oauthClientId: null,
  name: 'Claude',
  ownerUserId: 'user_1',
  createdAt: '2026-09-30T00:00:00Z',
  expiresAt: '2099-01-01T00:00:00Z',
  lastUsedAt: null,
  tokenPrefix: 'clsy_agt_prefix',
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PersonalAgents />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return { client }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.mocked(listPersonalAgents).mockResolvedValue({ agents: [] })
  vi.mocked(createPersonalAgent).mockResolvedValue({ agent, token: 'clsy_agt_test_secret' })
  vi.mocked(revokePersonalAgent).mockResolvedValue({ ok: true })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('personal agents', () => {
  it('creates a personal credential with explicit workspace access and hides its secret on close', async () => {
    setup()
    expect(screen.getAllByText('Loading…')).toBeTruthy()
    await screen.findByText('No API keys yet')
    fireEvent.click(screen.getByRole('button', { name: 'Create API key' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Claude' } })
    fireEvent.click(screen.getByLabelText('Restrict workspaces'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Create key' }).at(-1)!)
    await waitFor(() =>
      expect(createPersonalAgent).toHaveBeenCalledWith({
        name: 'Claude',
        expiresInDays: 30,
        access: 'view',
        selectedWorkspaces: null,
      }),
    )
    const prompt = (await screen.findByLabelText('API key')) as HTMLInputElement
    expect(prompt.value).toContain('clsy_agt_test_secret')

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByLabelText('API key')).toBeNull())
  })

  it('requires an explicit choice to grant edit access across all workspaces', async () => {
    setup()
    await screen.findByText('No API keys yet')
    fireEvent.click(screen.getByRole('button', { name: 'Create API key' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Backup' } })
    const submit = screen.getByRole('button', { name: 'Create key' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Restrict workspaces'))
    fireEvent.click(screen.getByLabelText('Create and edit notes and files'))
    fireEvent.click(submit)
    await waitFor(() => expect(createPersonalAgent).toHaveBeenCalledWith({
      name: 'Backup', expiresInDays: 30, access: 'edit', selectedWorkspaces: null,
    }))
  })

  it('distinguishes OAuth apps from keys and never renders an app token prefix', async () => {
    vi.mocked(listPersonalAgents).mockResolvedValue({ agents: [
      { ...agent, oauthClientId: 'client', tokenPrefix: 'private-prefix', expiresAt: null },
      { ...agent, id: 'second', name: 'Backup' },
    ] })
    setup()
    await screen.findByText('Claude')
    const apps = screen.getByRole('table', { name: 'Connected applications' })
    const keys = screen.getByRole('table', { name: 'API keys' })
    expect(apps.textContent).toContain('Claude')
    expect(apps.textContent).not.toContain('Backup')
    expect(keys.textContent).toContain('Backup')
    expect(keys.textContent).not.toContain('Claude')
    expect(screen.getByRole('button', { name: 'Disconnect Claude' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Revoke Backup' })).toBeTruthy()
    expect(screen.queryByText(/private-prefix/)).toBeNull()
  })

  it('keeps cached agents visible through a failed refresh and retries in place', async () => {
    vi.mocked(listPersonalAgents)
      .mockResolvedValueOnce({ agents: [agent] })
      .mockRejectedValueOnce(new Error('private diagnostic'))
    const { client } = setup()
    await screen.findByText('Claude')
    await client.invalidateQueries()
    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText('Claude')).toBeTruthy()
    expect(screen.queryByText('private diagnostic')).toBeNull()
    fireEvent.click(retry)
    await screen.findByText('No API keys yet')
  })

  it('lists personal agents and disconnects only the selected identity', async () => {
    vi.mocked(listPersonalAgents).mockResolvedValue({ agents: [agent] })
    setup()
    expect(await screen.findByText('Claude')).toBeTruthy()
    const search = screen.getByLabelText('Search connections')
    fireEvent.change(search, { target: { value: 'unknown' } })
    expect(screen.getByText('No matching API keys')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'prefix' } })
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Claude' }))
    expect(revokePersonalAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(revokePersonalAgent).toHaveBeenCalledWith('personal_1'))
  })
})
