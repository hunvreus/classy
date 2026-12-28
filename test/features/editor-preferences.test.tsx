// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useEditorPreferences } from '@/lib/editor/preferences'
import type { Profile } from '@/lib/profile/api'
import { queryKeys } from '@/lib/query'
import { pending as response } from '../pending'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const profile: Profile = {
  id: 'account', name: 'Editor', email: 'user@example.org', handle: null, image: null, identities: [],
  config: { editor: { previews: { notes: false } }, sidebar: { workspaces: { one: { showFavorites: false } } } },
}
const fetchMock = vi.fn<typeof fetch>()
const saved = (config: Profile['config']) => Response.json({ ...profile, config })
const key = queryKeys.profile()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(key, profile)
  const mount = () => renderHook(useEditorPreferences, {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  return { client, mount, ...mount() }
}

it('persists only the changed preference when immediately leaving settings', async () => {
  fetchMock.mockResolvedValueOnce(saved({ editor: { showStats: true } }))
  const { client, result, unmount } = setup()
  act(() => result.current.setShowEditorStats(true))
  unmount()
  await waitFor(() => expect(client.getQueryData<Profile>(key)?.config.editor?.showStats).toBe(true))
  const [path, request] = fetchMock.mock.calls[0]
  expect(path).toBe('/api/user/config')
  expect(new Headers(request?.headers).get('X-Classy-Account')).toBe(profile.id)
  expect(JSON.parse(String(request?.body))).toEqual({ config: { editor: { showStats: true } } })
})

it('keeps pending choices visible through navigation, previous replies and profile refreshes', async () => {
  const first = response<Response>()
  const second = response<Response>()
  fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const { client, result, mount, unmount } = setup()
  act(() => result.current.setPreviewEnabled('files', false))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  act(() => result.current.setWorkspaceSidebarPreferences('one', { sectionOrder: ['workspace', 'favorites'] }))
  unmount()
  client.setQueryData(key, { ...profile, name: 'Updated' })
  const next = mount()
  const pending = () => {
    expect(next.result.current.preferences.previews).toMatchObject({ files: false, notes: false })
    expect(next.result.current.preferences.sidebar.workspaces.one).toMatchObject({
      showFavorites: false, sectionOrder: ['workspace', 'favorites'],
    })
  }
  await waitFor(pending)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const editor = { previews: { files: false, notes: false } }
  first.resolve(saved({ ...profile.config, editor }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  pending()
  second.resolve(saved({ editor, sidebar: { workspaces: { one: { showFavorites: false, sectionOrder: ['workspace', 'favorites'] } } } }))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  pending()
  expect(client.getQueryData<Profile>(key)?.name).toBe('Updated')
})

it('rolls back a rejected patch and lets the same selection be retried', async () => {
  const first = response<Response>()
  fetchMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved({ editor: { textSize: 'lg' } }))
  const { client, result } = setup()
  act(() => result.current.setEditorTextSize('lg'))
  await waitFor(() => expect(result.current.preferences.editorTextSize).toBe('lg'))
  first.resolve(Response.json({ error: 'Request failed' }, { status: 400 }))
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  await waitFor(() => expect(result.current.preferences.editorTextSize).toBe('base'))
  act(() => result.current.setEditorTextSize('lg'))
  await waitFor(() => expect(client.getQueryData<Profile>(key)?.config.editor?.textSize).toBe('lg'))
})

it('does not apply an old save or its pending choices after switching accounts', async () => {
  const save = response<Response>()
  fetchMock.mockReturnValueOnce(save.promise)
  const { client, result } = setup()
  act(() => result.current.setShowEditorStats(true))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  const other = { ...profile, id: 'another' }
  act(() => { client.setQueryData(key, other) })
  await waitFor(() => expect(result.current.preferences.showEditorStats).toBe(false))
  save.resolve(saved({ editor: { showStats: true } }))
  await waitFor(() => expect(client.isMutating()).toBe(0))
  expect(client.getQueryData(key)).toEqual(other)
})

it('allows theme changes when browser storage is blocked', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  fetchMock.mockResolvedValueOnce(saved({ appearance: { theme: 'dark' } }))
  const { client, result } = setup()
  act(() => result.current.setTheme('dark'))
  await waitFor(() => expect(client.getQueryData<Profile>(key)?.config.appearance?.theme).toBe('dark'))
})
