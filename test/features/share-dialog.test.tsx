// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ShareDialog } from '@/features/workspace/share/dialog'
import type { ShareList } from '@/features/workspace/share/share-list'
import { HttpError } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import { listResourceShares, upsertUserShare, type ResourceSharesView } from '@/lib/shares/api'
import { pending } from '../pending'

vi.mock('@/lib/shares/api', () => ({
  deleteUserShare: vi.fn(), setPublicShare: vi.fn(), listResourceShares: vi.fn(), upsertUserShare: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({ Link: () => null }))
vi.mock('@/features/workspace/share/share-list', () => ({
  ShareList: ({ entries, onAccessLevelChange }: ComponentProps<typeof ShareList>) =>
    <button onClick={() => onAccessLevelChange(entries[0], 'edit')}>Change access</button>,
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const key = queryKeys.share('w', 'note', 'n')
const view: ResourceSharesView = {
  resourceId: 'n', resourceType: 'note', workspaceId: 'w', url: '/n', publicAccess: 'off',
  workspace: { id: 'w', name: 'Workspace', image: null }, shares: [],
  invites: [{ id: 'pending', invitedByUserId: 'u', createdAt: '', updatedAt: '', accessLevel: 'view', email: 'a@example.com' }],
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(key, view)
  vi.mocked(listResourceShares).mockImplementation(async () => client.getQueryData(key)!)
  render(<QueryClientProvider client={client}><TooltipProvider>
    <ShareDialog open onOpenChange={vi.fn()} target={{ ...view, label: 'Note' }} />
  </TooltipProvider></QueryClientProvider>)
  return client
}

it('changes only the original invitation, never re-creating it by email after revocation', async () => {
  vi.mocked(upsertUserShare).mockRejectedValueOnce(new Error('Invite not found'))
  setup()
  fireEvent.click(screen.getByText('Change access'))
  await screen.findByText('Invite not found')
  expect(upsertUserShare).toHaveBeenCalledWith('w', 'note', 'n', { inviteId: 'pending', accessLevel: 'edit' })
})

it('preserves an independent link access update when an invite edit is rejected', async () => {
  const request = pending<ResourceSharesView>()
  vi.mocked(upsertUserShare).mockReturnValueOnce(request.promise)
  const client = setup()
  fireEvent.click(screen.getByText('Change access'))
  await waitFor(() => expect(upsertUserShare).toHaveBeenCalledOnce())
  act(() => {
    client.setQueryData(key, { ...view, publicAccess: 'comment' })
    request.reject(new Error('Access changed'))
  })
  await screen.findByText('Access changed')
  expect(client.getQueryData(key)).toEqual({ ...view, publicAccess: 'comment' })
})

function invite(addresses: string) {
  setup()
  fireEvent.click(screen.getByText('Invite by email'))
  const input = screen.getByPlaceholderText(/john@example.com/) as HTMLInputElement
  fireEvent.change(input, { target: { value: addresses } })
  fireEvent.click(screen.getByText('Send'))
  return input
}

it('validates the whole batch before sending anything', async () => {
  invite('a@example.com, typo, b@example.com')
  await screen.findByText(/Invalid email: typo/)
  expect(upsertUserShare).not.toHaveBeenCalled()
})

it('keeps only unsent emails after a partial failure and refreshes access', async () => {
  vi.mocked(upsertUserShare).mockResolvedValueOnce(view).mockRejectedValueOnce(new Error('Seats full'))
  const input = invite('a@example.com, b@example.com, B@example.com, c@example.com, d@example.com')
  await screen.findByText('Seats full')
  expect(upsertUserShare).toHaveBeenCalledTimes(2)
  expect(input.value).toBe('c@example.com, d@example.com')
  await waitFor(() => expect(listResourceShares).toHaveBeenCalled())
})

it('continues a batch when the recipient already belongs to the workspace', async () => {
  vi.mocked(upsertUserShare)
    .mockRejectedValueOnce(new HttpError(409, 'Already a member', { code: 'already_workspace_member' }))
    .mockResolvedValueOnce(view)
  invite('member@example.com, guest@example.com')
  await waitFor(() => expect(upsertUserShare).toHaveBeenCalledTimes(2))
  expect(vi.mocked(upsertUserShare).mock.calls.at(-1)?.[3]).toMatchObject({ email: 'guest@example.com' })
})
