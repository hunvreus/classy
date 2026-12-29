// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SettingsLayout } from '@/features/settings/settings-layout'
import { signOut } from '@/lib/auth/session'
import { listenForDesktopSettings } from '@/lib/desktop'
import { queryKeys } from '@/lib/query'

const navigate = vi.hoisted(() => vi.fn())
const preloadRoute = vi.hoisted(() => vi.fn())

const routerMocks = vi.hoisted(() => ({
  Link: ({ to, onClick, ...props }: ComponentProps<'a'> & { to: string }) => (
    <a href={to} {...props} onClick={event => {
      onClick?.(event)
      event.preventDefault()
    }} />
  ),
  Outlet: () => <div>Settings content</div>,
  useNavigate: () => navigate,
  useRouter: () => ({ preloadRoute, history: { length: 1 } }),
  useRouterState: ({ select }: { select: (state: { location: { pathname: string; state: { __TSR_index: number } } }) => string }) =>
    select({ location: { pathname: '/settings/preferences', state: { __TSR_index: 0 } } }),
}))

const apiMocks = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  loadCollabSession: vi.fn(),
  loadNote: vi.fn(),
  loadWorkspaceById: vi.fn(),
  loadWorkspaceEntries: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => routerMocks)
vi.mock('@/hooks/use-app-events', () => ({ useAppEvents: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ signOut: vi.fn() }))
vi.mock('@/lib/workspace/api', () => apiMocks)

describe('settings navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches: false,
      media: query,
      onchange: null,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    }))
    navigate.mockReturnValue(new Promise(() => {}))
    preloadRoute.mockResolvedValue(undefined)
    apiMocks.listWorkspaces.mockResolvedValue({ workspaces: [] })
    window.sessionStorage.setItem('classy-last-app-path', '/hunvreus/notes/note_1')
  })

  afterEach(() => {
    cleanup()
    window.sessionStorage.clear()
    vi.unstubAllGlobals()
  })

  it('shows the current account, unread status and sign-out action inside Settings', async () => {
    const client = createQueryClient()
    client.setQueryData(queryKeys.notifications(), { notifications: [{ id: 'new', readAt: null }], settings: [] })
    render(<QueryClientProvider client={client}><SettingsLayout /></QueryClientProvider>)
    const user = screen.getByRole('button', { name: 'User menu' })
    expect(user.closest('[data-sidebar="footer"]')).toBeTruthy()
    expect(user.querySelector('[data-slot="avatar"]')?.textContent).toBe('A')
    expect(user.getAttribute('aria-description')).toBe('Unread notifications')
    fireEvent.keyDown(user, { key: 'Enter' })
    const exit = await screen.findByRole('menuitem', { name: 'Sign out' })
    expect(screen.getAllByRole('menuitem').at(-1)).toBe(exit)
    expect(exit.previousElementSibling?.getAttribute('role')).toBe('separator')
    expect(screen.getByText('Alex')).toBeTruthy()
    expect(screen.getByText('@alex')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Notifications' }).getAttribute('aria-description')).toBe('Unread notifications')
    fireEvent.click(exit)
    expect(signOut).toHaveBeenCalledWith('/login')
  })

  it('opens the user menu in the mobile sidebar when scrollbars take the page below the desktop breakpoint', async () => {
    vi.stubGlobal('innerWidth', 776)
    const media = window.matchMedia('screen')
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...media, media: query, matches: query.includes('width') }))
    render(<QueryClientProvider client={createQueryClient()}><SettingsLayout /></QueryClientProvider>)
    expect(screen.queryByRole('button', { name: 'User menu' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Sidebar' }))
    const user = await screen.findByRole('button', { name: 'User menu' })
    expect(screen.getByRole('dialog', { name: 'Sidebar' }).contains(user)).toBe(true)
    fireEvent.keyDown(user, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sidebar' })).toBeNull())
  })

  it('keeps computer settings out of account settings and provides desktop server navigation', () => {
    const client = createQueryClient()
    const settings = () => <QueryClientProvider client={client}><SettingsLayout /></QueryClientProvider>
    const view = render(settings())
    expect(screen.queryByText('This computer')).toBeNull()
    fireEvent.keyDown(window, { key: 'o', metaKey: true })
    expect(navigate).not.toHaveBeenCalled()
    const open = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('classyLocal', vi.fn())
    vi.stubGlobal('classyManageHosts', open)
    view.rerender(settings())
    expect(screen.queryByText('This computer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Manage servers/ }))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.queryByText(/Connected to/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Preferences' })).toBeTruthy()
  })

  it('hands a desktop picker command to the workspace once and respects open dialogs', () => {
    const local = vi.fn()
    vi.stubGlobal('classyLocal', local)
    const signOut = vi.fn()
    const stop = listenForDesktopSettings(navigate, signOut)
    const client = createQueryClient()
    const layout = (modal: boolean) => (
      <QueryClientProvider client={client}>
        <SettingsLayout />
        {modal && <div role="dialog" />}
      </QueryClientProvider>
    )
    const view = render(layout(true))
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    expect(navigate).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
    view.rerender(layout(false))
    fireEvent.keyDown(window, { key: 'O', ctrlKey: true, shiftKey: true })
    expect(local).toHaveBeenCalledExactlyOnceWith('folder')
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true })
    expect(local).toHaveBeenLastCalledWith('file')
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    expect(navigate).toHaveBeenCalledWith('/settings/preferences')
    window.dispatchEvent(new Event('classy-sign-out'))
    expect(signOut).toHaveBeenCalledOnce()
    stop?.()
    window.dispatchEvent(new Event('classy-sign-out'))
    expect(signOut).toHaveBeenCalledOnce()
  })

  it.each([
    ['notes', 'noteId'],
    ['folders', 'folderId'],
    ['files', 'fileId'],
  ])('preloads the remembered %s route and fetches content only for notes', async (section, key) => {
    const path = '/alex/' + section + '/item?view=preview#anchor'
    window.sessionStorage.setItem('classy-last-app-path', path)
    apiMocks.listWorkspaces.mockResolvedValue({ workspaces: [{ id: 'w', handle: 'alex', role: null }] })
    apiMocks.loadWorkspaceById.mockResolvedValue({})
    apiMocks.loadWorkspaceEntries.mockResolvedValue({})
    apiMocks.loadNote.mockResolvedValue({})
    render(<QueryClientProvider client={createQueryClient()}><SettingsLayout /></QueryClientProvider>)

    await waitFor(() => expect(apiMocks.loadWorkspaceEntries).toHaveBeenCalledWith('w'))
    expect(preloadRoute).toHaveBeenCalledWith({
      to: '/$workspaceHandle/' + section + '/$' + key,
      params: { workspaceHandle: 'alex', [key]: 'item' },
    })
    if (section === 'notes') expect(apiMocks.loadNote).toHaveBeenCalledWith('w', 'item')
    else expect(apiMocks.loadNote).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: 'Back to app' }).getAttribute('href')).toBe(path)
  })

  it('shows the workspace skeleton immediately when returning to the app', async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SettingsLayout />
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('link', { name: 'Back to app' }))

    await waitFor(() => {
      expect(screen.getByRole('main').querySelector('[data-slot=skeleton]')).toBeTruthy()
      expect(screen.getByText('Search')).toBeTruthy()
    })
    expect(screen.queryByText('Settings content')).toBeNull()
    expect(navigate).toHaveBeenCalledWith({ href: '/hunvreus/notes/note_1' })
  })

  it('lets modified back-to-app clicks use native link navigation', () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SettingsLayout />
      </QueryClientProvider>,
    )

    const link = screen.getByRole('link', { name: 'Back to app' })
    expect(link.getAttribute('href')).toBe('/hunvreus/notes/note_1')

    fireEvent.click(link, { metaKey: true })

    expect(screen.getByText('Settings content')).toBeTruthy()
    expect(navigate).not.toHaveBeenCalled()
  })
})

function createQueryClient() {
  const client = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false, staleTime: Infinity },
    },
  })
  client.setQueryData(queryKeys.profile(), { id: 'alex', name: 'Alex', handle: 'alex', image: null })
  client.setQueryData(queryKeys.notifications(), { notifications: [], settings: [] })
  return client
}
