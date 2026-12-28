// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceFileSettingsSection } from '@/features/settings/workspaces/workspace-file-settings-section'
import { useWorkspaceConfig } from '@/features/settings/workspaces/use-workspace-config'
import { queryKeys } from '@/lib/query'
import type { WorkspaceSettings } from '@/lib/workspace/settings-api'
import { pending } from '../pending'

const request = vi.fn<typeof fetch>()
const initial: WorkspaceSettings = {
  role: 'owner', members: [], invites: [],
  workspace: {
    id: 'one', name: 'Original', handle: 'original', image: null, default: false,
    config: {}, createdByUserId: 'owner', createdAt: '', updatedAt: '',
  },
}
const key = queryKeys.workspaceSettings('one')
const saved = (config: WorkspaceSettings['workspace']['config']) =>
  Response.json({ ...initial, workspace: { ...initial.workspace, config } })

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  const client = new QueryClient()
  function Form() {
    const { data } = useQuery({ queryKey: key, initialData: initial, queryFn: async () => initial, enabled: false })
    const options = useWorkspaceConfig(data.workspace, 'owner')
    return <WorkspaceFileSettingsSection {...options} />
  }
  const view = render(<QueryClientProvider client={client}><Form /></QueryClientProvider>)
  return { client, ...view }
}

it('saves normalized paths when navigating away before autosave and leaves other fields alone', async () => {
  request.mockResolvedValueOnce(saved({ files: { path: 'photos' } }))
  const { unmount } = setup()
  fireEvent.change(screen.getByLabelText('Subfolder'), { target: { value: ' photos ' } })
  unmount()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('/api/workspaces/one/settings')
  expect(new Headers(init?.headers).get('X-Classy-Account')).toBe('owner')
  expect(JSON.parse(String(init?.body))).toEqual({ config: { files: { path: 'photos' } } })
})

it('keeps invalid drafts local while letting another setting save', async () => {
  const { client } = setup()
  request.mockResolvedValueOnce(saved({ files: { allowed: { images: false } } }))
  const input = screen.getByLabelText('Subfolder') as HTMLInputElement
  fireEvent.change(input, { target: { value: '../invalid' } })
  fireEvent.blur(input)
  fireEvent.click(screen.getAllByRole('switch')[0])
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ config: { files: { allowed: { images: false } } } })
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(input.value).toBe('../invalid')
  expect(input.getAttribute('aria-invalid')).toBe('true')
})

it('does not replay a stale form over refreshed settings or revert a concurrent rename', async () => {
  const server = pending<Response>()
  request.mockReturnValueOnce(server.promise)
  const { client } = setup()
  const input = screen.getByLabelText('Subfolder') as HTMLInputElement
  const renamed = { ...initial.workspace, name: 'Renamed', config: { files: { path: 'assets' } } }
  act(() => { client.setQueryData(key, { ...initial, workspace: renamed }) })
  await waitFor(() => expect(input.value).toBe('assets'))
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('switch')[0])
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  server.resolve(saved({ files: { path: 'assets', allowed: { images: false } } }))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(client.getQueryData<WorkspaceSettings>(key)?.workspace).toMatchObject(renamed)
})

it('retains a rejected folder and retries on Enter without editing the path again', async () => {
  request.mockResolvedValueOnce(Response.json({ error: 'Temporary failure' }, { status: 503 }))
    .mockResolvedValueOnce(saved({ files: { path: 'assets' } }))
  const { client } = setup()
  const input = screen.getByLabelText('Subfolder') as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'assets' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'))
  expect(input.value).toBe('assets')
  input.focus()
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(client.getQueryData<WorkspaceSettings>(key)?.workspace.config.files?.path).toBe('assets'))
  expect(input.getAttribute('aria-invalid')).toBe('false')
})

it('releases a saved draft to show later updates without requiring blur', async () => {
  request.mockResolvedValueOnce(saved({ files: { path: 'assets' } }))
  const { client } = setup()
  const input = screen.getByLabelText('Subfolder') as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'assets' } })
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1), { timeout: 3000 })
  await waitFor(() => expect(client.isMutating()).toBe(0))
  act(() => client.setQueryData(key, { ...initial, workspace: { ...initial.workspace, config: { files: { path: 'new' } } } }))
  await waitFor(() => expect(input.value).toBe('new'))
  expect(request).toHaveBeenCalledTimes(1)
})
