// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkspaceMembersSection } from '@/features/settings/workspaces/workspace-members-section'
import { useWorkspaceMembers } from '@/features/settings/workspaces/use-workspace-members'
import { HttpError } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import {
  inviteWorkspaceMember,
  removeWorkspaceMember,
  updateWorkspaceMemberRole,
  type WorkspaceSettings,
} from '@/lib/workspace/api'
import { pending } from '../pending'

vi.mock('@/lib/workspace/api', () => ({
  inviteWorkspaceMember: vi.fn(),
  removeWorkspaceMember: vi.fn(),
  updateWorkspaceMemberRole: vi.fn(),
}))
const initial: WorkspaceSettings = {
  role: 'owner', invites: [],
  workspace: {
    id: 'w', name: 'Original', handle: 'original', image: null, default: false,
    config: {}, createdByUserId: 'owner', createdAt: '', updatedAt: '',
  },
  members: [{
    id: 'a', handle: null, name: 'A', email: 'a@example.com', image: null, role: 'member',
    status: 'active', createdAt: '', updatedAt: '',
  }],
}
const key = queryKeys.workspaceSettings('w')

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function setup() {
  const client = new QueryClient()
  const setError = vi.fn()
  const { result } = renderHook(() => {
    const { data } = useQuery({ queryKey: key, initialData: initial, queryFn: async () => initial, enabled: false })
    return useWorkspaceMembers(data, setError)
  }, {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  return { client, result, setError }
}

it.each(['remove', 'change'] as const)('preserves a concurrent settings update after failed member %s', async operation => {
  const request = pending<{ ok: true }>()
  const send = operation === 'remove' ? removeWorkspaceMember : updateWorkspaceMemberRole
  vi.mocked(send).mockReturnValueOnce(request.promise)
  const { client, result, setError } = setup()
  const member = result.current.entries[0]
  act(() => {
    if (operation === 'remove') void result.current.removeEntry(member)
    else void result.current.changeRole(member, 'admin')
  })
  await waitFor(() => expect(send).toHaveBeenCalled())
  await waitFor(() => {
    if (operation === 'remove') expect(result.current.entries).toHaveLength(0)
    else expect(result.current.entries[0].role).toBe('admin')
  })
  const workspace = { ...initial.workspace, name: 'Updated', config: { localSync: false } }
  act(() => {
    client.setQueryData<WorkspaceSettings>(key, current => current && { ...current, workspace })
    request.reject(new HttpError(403, 'Permission changed'))
  })
  await waitFor(() => expect(setError).toHaveBeenCalledWith('Permission changed'))
  expect(client.getQueryData(key)).toEqual({ ...initial, workspace })
})

it('keeps only unsent invitations for retry and reports a partial failure in the dialog', async () => {
  const send = vi.mocked(inviteWorkspaceMember)
  send.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new HttpError(409, 'Out of seats'))
  const { client, result } = setup()
  act(() => result.current.setInviteEmails('b@example.com,B@example.com,c@example.com,d@example.com'))
  act(() => result.current.inviteMember())
  await waitFor(() => expect(result.current.inviteEmailsError).toContain('Out of seats'))
  expect(send).toHaveBeenNthCalledWith(2, 'w', { email: 'c@example.com', role: 'member' })
  expect(result.current.inviteEmails).toBe('c@example.com, d@example.com')
  expect(result.current.inviteEmailsError).toContain('Out of seats')
  expect(client.getQueryState(key)?.isInvalidated).toBe(true)
})

it('drops delegated revocation on cancel and requires an explicit confirmation for each member', async () => {
  const members = [...initial.members, { ...initial.members[0], id: 'b', name: 'B' }]
  const data = { ...initial, members }
  const send = vi.mocked(removeWorkspaceMember).mockResolvedValue({ ok: true })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <WorkspaceMembersSection sessionUserId="owner" data={data} setError={vi.fn()} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
  const first = within(screen.getByRole('alertdialog'))
  fireEvent.click(first.getByRole('checkbox'))
  fireEvent.click(first.getByText('Cancel'))
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1])
  const second = within(screen.getByRole('alertdialog'))
  expect(second.getByRole('checkbox').getAttribute('aria-checked')).toBe('false')
  fireEvent.click(second.getByText('Remove'))
  await waitFor(() => expect(send).toHaveBeenCalledWith('w', 'b', false))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
