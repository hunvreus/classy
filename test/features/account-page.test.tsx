// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'

import { AccountPage } from '@/features/settings/account-page'
import { deployment } from '@/lib/deployment'
import { queryKeys } from '@/lib/query'
import type { Profile } from '@/lib/profile/api'

const { signIn, linkSocial } = vi.hoisted(() => ({ signIn: vi.fn(), linkSocial: vi.fn() }))
vi.mock('@/lib/auth/client', () => ({ authClient: { signIn: { social: signIn }, linkSocial } }))
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ invalidate: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const profile: Profile = {
    name: 'Alex', email: 'alex@example.org', id: 'alex', config: {}, handle: null, image: null,
    identities: [{ provider: 'Email', value: 'alex@example.org' }],
  }
  const writes: { account: string | null, body: unknown }[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/navigation/auth-methods') return Response.json({ email: true, google: true, github: false })
    if (path !== '/api/user') throw new Error('Unexpected path ' + path)
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body))
      writes.push({ account: new Headers(init.headers).get('X-Classy-Account'), body })
      Object.assign(profile, body)
    }
    return Response.json(profile)
  })
  client.setQueryData(queryKeys.profile(), { ...profile })
  render(<QueryClientProvider client={client}><AccountPage /></QueryClientProvider>)
  return { profile, client, writes }
}

it('keeps edits through preference updates and sends only the edited fields to the right account', async () => {
  const { client, profile, writes } = setup()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alex Doe' } })
  act(() => { client.setQueryData(queryKeys.profile(), { ...profile, handle: 'new-handle', config: { appearance: { theme: 'dark' } } }) })
  await screen.findByDisplayValue('new-handle')
  expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Alex Doe')
  fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
  await waitFor(() => expect(writes).toEqual([{ account: profile.id, body: { name: 'Alex Doe' } }]))
})

it('allows an account with no handle to save a name without submitting an empty handle', async () => {
  const { writes } = setup()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Pat' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
  await waitFor(() => expect(writes).toEqual([{ account: 'alex', body: { name: 'Pat' } }]))
})

it('only offers enabled providers and links the current account', async () => {
  linkSocial.mockResolvedValue({ error: { message: 'Already in use' } })
  setup()
  await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Connect' })).toHaveLength(1))
  expect(screen.queryByText('GitHub')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(linkSocial).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', callbackURL: '/settings/account' })))
  expect(signIn).not.toHaveBeenCalled()
  expect((await screen.findByRole('alert')).textContent).toContain('Already in use')
})

it('opens account settings in a browser when the desktop bridge only supports sign-in', async () => {
  vi.stubGlobal('classyDesktopSignIn', { postMessage: vi.fn() })
  setup()
  expect((await screen.findByRole('link', { name: /Connect/ })).getAttribute('href')).toBe('/settings/account')
  expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
})

it('explains how to request account deletion on a private server', () => {
  setup()
  expect(screen.queryByRole('button', { name: 'Delete account' })).toBeNull()
  expect(screen.getByText(/contact your server administrator/i)).toBeDefined()
})

it('uses the configured contact for deletion requests when available', () => {
  deployment.accountDeletionEmail = 'help@example.org'
  try {
    setup()
    const contact = screen.getByRole('link', { name: 'help@example.org' })
    expect(contact.getAttribute('href')).toBe('mailto:help@example.org')
  } finally {
    delete deployment.accountDeletionEmail
  }
})
