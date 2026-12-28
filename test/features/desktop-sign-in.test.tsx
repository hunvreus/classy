// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { parseAuthMethods } from '@/lib/auth/config'
import { SignInStartup } from '@/features/auth/sign-in'
import { SignInPage } from '@/features/auth/sign-in-page'

vi.mock('@/lib/auth/client', () => ({ authClient: {} }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps every desktop method in place and enables just the ones this server supports', () => {
  const local = vi.fn()
  vi.stubGlobal('classyLocal', local)
  vi.stubGlobal('classyManageHosts', vi.fn())
  const view = render(<SignInPage methods={{ email: false, google: true, github: false }} />)
  const email = screen.getByRole<HTMLInputElement>('textbox')
  const github = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in with GitHub' })
  const google = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in with Google' })
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Continue with email' })
  expect([email.disabled, submit.disabled, google.disabled, github.disabled]).toEqual([true, true, false, true])
  view.rerender(<SignInPage methods={{ email: true, google: false, github: true }} />)
  expect([email.disabled, submit.disabled, google.disabled, github.disabled]).toEqual([false, false, true, false])
  fireEvent.click(screen.getByRole('button', { name: 'Open local files' }))
  expect(local).toHaveBeenCalledOnce()
})

it('keeps disabled methods out of the web form', () => {
  render(<SignInPage methods={{ email: false, google: true, github: false }} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByText('Sign in with GitHub')).toBeNull()
  expect(screen.getByText('Sign in with Google')).toBeTruthy()
  expect(screen.queryByText('Open local files')).toBeNull()
})

it('keeps local access and server changes available when no remote method is enabled', () => {
  const open = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('classyLocal', vi.fn())
  vi.stubGlobal('classyManageHosts', open)
  render(<SignInPage methods={{ email: false, google: false, github: false }} />)
  expect(screen.getByRole('status').textContent).toMatch(/No sign-in method/)
  expect(Array.from(document.querySelectorAll('section button:disabled'), button => button.textContent))
    .toEqual(['Continue with email', 'Sign in with Google', 'Sign in with GitHub'])
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Open local files' }).disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: /Manage servers/ }))
  expect(open).toHaveBeenCalledOnce()
})

it('only enables sign-in from a valid methods response', () => {
  const methods = { email: false, google: true, github: false }
  expect(parseAuthMethods(methods)).toEqual(methods)
  expect(parseAuthMethods({ ...methods, footer: 'Terms' })).toEqual(methods)
  for (const invalid of [null, {}, '<html>', { email: true }, { ...methods, google: 'false' }, { ...methods, github: 1 }]) {
    expect(() => parseAuthMethods(invalid)).toThrow('Invalid sign-in methods')
  }
})

it('skips the connection toast when startup finishes within 500 ms', () => {
  vi.useFakeTimers()
  const loading = vi.spyOn(toast, 'loading')
  const retry = vi.fn()
  const view = render(<SignInStartup status="loading" retry={retry} />)
  act(() => vi.advanceTimersByTime(499))
  view.rerender(<SignInStartup status="opening" retry={retry} />)
  act(() => vi.advanceTimersByTime(1000))
  expect(loading).not.toHaveBeenCalled()
})

it('updates a single slow connection toast in place until the connection succeeds', () => {
  vi.useFakeTimers()
  const loading = vi.spyOn(toast, 'loading')
  const retry = vi.fn()
  const view = render(<SignInStartup status="loading" retry={retry} />, {
    wrapper: ({ children }) => <><Toaster />{children}</>,
  })
  act(() => vi.advanceTimersByTime(499))
  expect(loading).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(loading).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(1))
  const notice = screen.getByText('Connecting…').closest('[data-sonner-toast]')
  expect(notice?.getAttribute('data-type')).toBe('loading')
  expect(notice?.querySelector('[data-icon] .animate-spin')).toBeTruthy()
  expect(notice?.closest('main')).toBeNull()
  for (let i = 0; i < 2; i++) {
    view.rerender(<SignInStartup status="failed" retry={retry} />)
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText('Couldn’t connect').closest('[data-sonner-toast]')).toBe(notice)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    view.rerender(<SignInStartup status="loading" retry={retry} />)
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText('Connecting…').closest('[data-sonner-toast]')).toBe(notice)
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1)
    expect(notice?.querySelector('button')).toBeNull()
    expect(notice?.getAttribute('data-removed')).not.toBe('true')
  }
  expect(retry).toHaveBeenCalledTimes(2)
  view.rerender(<SignInStartup status="opening" retry={retry} />)
  expect(toast.getToasts()).toHaveLength(0)
})

it('keeps local files, policies and one server button available throughout startup and retry', async () => {
  const local = vi.fn()
  const open = vi.fn().mockResolvedValue(undefined)
  const retry = vi.fn()
  const props = { local, server: { origin: 'https://app.classy.md', open }, retry }
  const view = render(<SignInStartup {...props} status="loading" />, {
    wrapper: ({ children }) => <><Toaster />{children}</>,
  })
  const server = screen.getByRole('button', { name: /Manage servers/ })
  expect(server.closest('[data-sign-in-form]')).toBeNull()
  expect(server.closest('footer')?.parentElement).toBe(screen.getByRole('main'))
  expect(server.getAttribute('data-variant')).toBe('ghost')
  expect(server.textContent).toBe('Classy Cloud (app.classy.md)')
  expect(server.querySelector('[data-symbol="cloud-server"]')).toBeTruthy()
  expect(screen.queryByText('Connecting…')).toBeNull()
  expect(document.querySelector('main [class*="blur"], main [role=status]')).toBeNull()
  expect(screen.getAllByRole('separator')).toHaveLength(1)
  expect(screen.getAllByRole('link')).toHaveLength(2)
  expect(document.querySelectorAll('button:disabled')).toHaveLength(3)
  view.rerender(<SignInStartup {...props} status="failed" />)
  const notice = (await screen.findByText('Couldn’t connect')).closest('[data-sonner-toast]')
  expect(notice?.closest('main')).toBeNull()
  expect(notice?.getAttribute('data-styled')).toBe('true')
  expect(notice?.getAttribute('data-x-position')).toBe('right')
  expect(notice?.getAttribute('data-y-position')).toBe('bottom')
  expect(notice?.getAttribute('data-dismissible')).toBe('false')
  const action = notice?.querySelector('button[data-slot=button]')
  expect(action?.textContent).toBe('Retry')
  expect(action?.getAttribute('data-variant')).toBe('destructive')
  expect(action?.getAttribute('data-size')).toBe('xs')
  expect(document.querySelectorAll('[data-sonner-toaster]')).toHaveLength(1)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('heading')).toBeNull()
  expect(screen.getByRole('button', { name: /Manage servers/ })).toBe(server)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  view.rerender(<SignInStartup {...props} status="loading" />)
  expect((await screen.findByText('Connecting…')).closest('[data-sonner-toast]')).toBe(notice)
  await waitFor(() => expect(screen.queryByText('Couldn’t connect')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Open local files' }))
  fireEvent.click(server)
  expect(retry).toHaveBeenCalledOnce()
  expect(local).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})

it('keeps one retry toast when the saved server name arrives after a failed connection', async () => {
  const origin = 'https://office.example.org'
  const open = vi.fn()
  const oldRetry = vi.fn()
  const retry = vi.fn()
  const view = render(<SignInStartup server={{ origin, open, loadingName: true }} status="failed" retry={oldRetry} />, {
    wrapper: ({ children }) => <><Toaster />{children}</>,
  })
  const action = await screen.findByRole('button', { name: 'Retry' })
  view.rerender(<SignInStartup server={{ origin, open, name: 'Studio' }} status="failed" retry={retry} />)
  expect(screen.getByRole('button', { name: /Manage servers, Studio/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry' })).toBe(action)
  fireEvent.click(action)
  expect(oldRetry).not.toHaveBeenCalled()
  expect(retry).toHaveBeenCalledOnce()
})
