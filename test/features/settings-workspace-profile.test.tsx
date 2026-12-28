// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { WorkspaceProfileSection } from '@/features/settings/workspaces/workspace-profile-section'
import { preparePicture } from '@/lib/profile/picture'
import { queryKeys } from '@/lib/query'
import { updateWorkspaceSettings, uploadWorkspaceAvatar, type WorkspaceSettings } from '@/lib/workspace/api'

vi.mock('@/lib/workspace/api', () => ({
  updateWorkspaceSettings: vi.fn(),
  uploadWorkspaceAvatar: vi.fn(),
}))

vi.mock('@/lib/profile/picture', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/profile/picture')>(),
  preparePicture: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const settings: WorkspaceSettings = {
  role: 'owner', members: [], invites: [],
  workspace: {
    id: 'w', name: 'Original', handle: 'original', image: null, default: false,
    config: {}, createdByUserId: 'owner', createdAt: '', updatedAt: '',
  },
}

function Profile() {
  const { data } = useQuery({
    queryKey: queryKeys.workspaceSettings('w'),
    initialData: settings,
    queryFn: async () => settings,
    enabled: false,
  })
  return <WorkspaceProfileSection workspace={data.workspace} />
}

it('saves image changes immediately and keeps each text draft independent', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const { container } = render(<QueryClientProvider client={new QueryClient()}><Profile /></QueryClientProvider>)
  const name = screen.getByLabelText('Name')
  const handle = screen.getByLabelText('Handle')
  fireEvent.change(name, { target: { value: 'New name' } })
  fireEvent.change(handle, { target: { value: 'New-handle' } })
  vi.mocked(uploadWorkspaceAvatar).mockResolvedValue('/avatar.png')
  const file = new File(['image'], 'avatar.png', { type: 'image/png' })
  const prepared = new File(['prepared'], 'picture.webp', { type: 'image/webp' })
  vi.mocked(preparePicture).mockResolvedValueOnce(prepared)
  const upload = screen.getByRole('button', { name: 'Upload workspace picture' })
  expect(upload.querySelector('[data-shape="square"]')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull()
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
  const remove = await screen.findByRole('button', { name: 'Remove picture' })
  await waitFor(() => expect(remove.hasAttribute('disabled')).toBe(false))
  expect(preparePicture).toHaveBeenCalledWith(file)
  expect(uploadWorkspaceAvatar).toHaveBeenCalledWith('w', prepared)
  expect(updateWorkspaceSettings).not.toHaveBeenCalled()

  vi.mocked(updateWorkspaceSettings).mockResolvedValueOnce(settings)
  fireEvent.click(remove)
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
  expect(updateWorkspaceSettings).not.toHaveBeenCalled()
  fireEvent.click(remove)
  fireEvent.click(await screen.findByRole('button', { name: 'Remove picture' }))
  await waitFor(() => expect(updateWorkspaceSettings).toHaveBeenCalledWith('w', { image: null }))
  await waitFor(() => expect(name.hasAttribute('disabled')).toBe(false))
  expect(screen.getByDisplayValue('New name')).toBe(name)
  expect(screen.getByDisplayValue('new-handle')).toBe(handle)

  vi.mocked(updateWorkspaceSettings).mockResolvedValueOnce({
    ...settings, workspace: { ...settings.workspace, name: 'New name' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save workspace name' }))
  await waitFor(() => expect(updateWorkspaceSettings).toHaveBeenLastCalledWith('w', { name: 'New name' }))
  await waitFor(() => expect(handle.hasAttribute('disabled')).toBe(false))
  expect(screen.getByDisplayValue('new-handle')).toBe(handle)
})
