// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'

import { deployment } from '@/lib/deployment'
import { OnboardingPage } from '@/features/onboarding/onboarding-page'

const navigate = vi.fn()
const { jsdom } = globalThis as typeof globalThis & { jsdom: { reconfigure(options: { url: string }): void } }
const originalUrl = window.location.href
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
afterEach(() => {
  delete deployment.onboardingOption
  cleanup()
  jsdom.reconfigure({ url: originalUrl })
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

function setup(href = '/settings/account') {
  vi.stubGlobal('createImageBitmap', async () => ({ close: vi.fn() }))
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview' }
    static revokeObjectURL() {}
  })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const profile = { id: 'user', name: 'Alex', handle: 'alex', image: null, config: {} }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const path = new URL(input, 'https://example.org').pathname
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null
    if (body) writes.push(body)
    switch (path) {
      case '/api/user/avatar': return Response.json({ url: '/image.png' })
      case '/api/user': return Response.json(Object.assign(profile, body))
      case '/api/onboarding':
        if (body.action === 'complete') profile.config = { onboarding: { completedAt: '2026-12-21' } }
        return Response.json({ profile })
      default: throw new Error('Unexpected path ' + path)
    }
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>
    <OnboardingPage returnHref={href} />
  </QueryClientProvider>)
  return writes
}

const button = (name: string) => screen.getByRole('button', { name })

it('validates and saves the profile in one screen without reading or creating workspaces', async () => {
  jsdom.reconfigure({ url: 'https://example.org/onboarding' })
  const writes = setup()
  const name = await screen.findByLabelText('Name')
  expect(screen.getByRole('heading', { name: 'Confirm your details' })).toBeTruthy()
  expect(screen.queryByText(/workspace/i)).toBeNull()
  fireEvent.change(name, { target: { value: '' } })
  fireEvent.click(button('Done'))
  expect(screen.getByText('Name is required.')).toBeTruthy()
  fireEvent.change(name, { target: { value: 'Alex Rivera' } })
  fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'ab' } })
  fireEvent.click(button('Done'))
  expect(screen.getByText(/Handle must/)).toBeTruthy()
  expect(writes).toEqual([])
  fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'Rivera' } })
  expect(screen.queryByRole('checkbox', { name: 'Optional setting' })).toBeNull()
  fireEvent.click(button('Done'))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/settings/account', replace: true }))
  expect(writes).toEqual([
    { handle: 'rivera', image: null, name: 'Alex Rivera' },
    { action: 'complete' },
  ])
  expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes('workspaces'))).toBe(false)
})

it('omits deployment options locally by default', async () => {
  jsdom.reconfigure({ url: 'http://127.0.0.1:3210/onboarding' })
  const writes = setup()
  await screen.findByLabelText('Picture')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Skip setup' })).toBeNull()
  fireEvent.click(button('Done'))
  await waitFor(() => expect(navigate).toHaveBeenCalled())
  expect(writes).toEqual([{ handle: 'alex', image: null, name: 'Alex' }, { action: 'complete' }])
})

it('supports dropping and removing a picture without uploading', async () => {
  setup()
  await screen.findByLabelText('Picture')
  expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull()
  const upload = button('Upload profile picture')
  const file = new File(['image'], 'photo.gif', { type: 'image/gif' })
  fireEvent.drop(upload, { dataTransfer: { types: ['Files'], files: [file, file] } })
  expect(screen.getByText('Choose one picture at a time.')).toBeTruthy()
  fireEvent.drop(upload, { dataTransfer: { types: ['Files'], files: [file] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Remove picture' }))
  expect(screen.queryByRole('button', { name: 'Remove picture' })).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('saves the hosted preference without requiring a mail provider', async () => {
  const save = vi.fn()
  deployment.onboardingOption = { label: 'Optional setting', initial: true, save }
  const writes = setup()
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Optional setting' }))
  fireEvent.click(button('Done'))
  await waitFor(() => expect(navigate).toHaveBeenCalled())
  expect(save).toHaveBeenCalledWith(false)
  expect(writes).toEqual([
    { handle: 'alex', image: null, name: 'Alex' },
    { action: 'complete' },
  ])
})

it('only uploads a selected picture on Done and saves the returned URL', async () => {
  const writes = setup()
  const input = await screen.findByLabelText('Picture')
  const file = new File(['image'], 'photo.gif', { type: 'image/gif' })
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByRole('button', { name: 'Remove picture' })
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(button('Done'))
  await waitFor(() => expect(navigate).toHaveBeenCalled())
  expect(writes[0]).toEqual({ handle: 'alex', image: '/image.png', name: 'Alex' })
})

it('preserves the route and landing fields when onboarding changes the personal handle', async () => {
  setup('/alex/notes/n1?upgrade=team#p')
  fireEvent.change(await screen.findByLabelText('Handle'), { target: { value: 'rivera' } })
  fireEvent.click(button('Done'))
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/rivera/notes/n1?upgrade=team#p', replace: true }))
})
