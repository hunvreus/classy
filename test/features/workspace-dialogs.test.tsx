// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkspaceDangerZone } from '@/features/settings/workspaces/workspace-danger-zone'
import { AddWorkspaceDialog } from '@/features/workspace/add-workspace-dialog'
import { HttpError } from '@/lib/http'
import { deleteWorkspace, leaveWorkspace, type WorkspaceRole } from '@/lib/workspace/api'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/lib/workspace/api', () => ({ deleteWorkspace: vi.fn(), leaveWorkspace: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function Workspace({ role = 'owner', isDefault = false }: { role?: WorkspaceRole; isDefault?: boolean }) {
  const workspace = {
    id: 'w', name: 'Studio', handle: 'studio', image: null, default: isDefault,
    config: {}, createdByUserId: 'owner', createdAt: '', updatedAt: '',
  }
  return (
    <TooltipProvider>
      <WorkspaceDangerZone workspace={workspace} role={role} setError={vi.fn()} />
    </TooltipProvider>
  )
}

it.each([
  ['owner', false, false, true],
  ['member', false, true, false],
  ['admin', false, true, false],
  ['owner', true, false, false],
  ['member', true, false, false],
] as const)('checks leave and delete permissions for %s (default %s)', (role, isDefault, leave, remove) => {
  render(<QueryClientProvider client={new QueryClient()}><Workspace role={role} isDefault={isDefault} /></QueryClientProvider>)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Leave' }).disabled).toBe(!leave)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(!remove)
})

it('rechecks permissions if the workspace becomes the default during a confirmation', () => {
  const client = new QueryClient()
  const page = (isDefault: boolean) => (
    <QueryClientProvider client={client}><Workspace role="member" isDefault={isDefault} /></QueryClientProvider>
  )
  const view = render(page(false))
  fireEvent.click(screen.getByText('Leave'))
  view.rerender(page(true))
  const dialog = within(screen.getByRole('alertdialog'))
  const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Leave workspace' })
  expect(confirm.disabled).toBe(true)
  fireEvent.click(confirm)
  expect(leaveWorkspace).not.toHaveBeenCalled()
})

it('explains a blocked deletion inside the confirmation and clears it when dismissed', async () => {
  const message = 'End billing before deleting this workspace.'
  vi.mocked(deleteWorkspace).mockRejectedValueOnce(new HttpError(409, message))
  render(<QueryClientProvider client={new QueryClient()}><Workspace /></QueryClientProvider>)
  fireEvent.click(screen.getByText('Delete'))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete workspace' }).disabled).toBe(true)
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'studio' } })
  fireEvent.click(dialog.getByRole('button', { name: 'Delete workspace' }))
  expect((await dialog.findByRole('alert')).textContent).toContain(message)
  expect(dialog.getByRole<HTMLInputElement>('textbox', { name: 'Workspace handle' }).value).toBe('studio')
  fireEvent.click(dialog.getByText('Cancel'))
  fireEvent.click(screen.getByText('Delete'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('')
})

it('describes handle conflicts once beside the input and clears them on edit', async () => {
  const message = 'Workspace handle already in use'
  const create = vi.fn().mockRejectedValue(new HttpError(409, message))
  render(<AddWorkspaceDialog open onCreate={create} onOpenChange={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Studio' } })
  const handle = screen.getByLabelText('Handle')
  fireEvent.change(handle, { target: { value: 'studio' } })
  fireEvent.click(screen.getByText('Create workspace'))
  expect(await screen.findAllByText(message)).toHaveLength(1)
  expect(handle.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(handle, { target: { value: 'studio2' } })
  expect(screen.queryByText(message)).toBeNull()
})
