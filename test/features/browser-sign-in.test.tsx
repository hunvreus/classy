// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SignInPage } from '@/features/auth/sign-in-page'

vi.mock('@/lib/auth/client', () => ({ authClient: {} }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each(['Google', 'GitHub'])('waits for %s and cancels only the current browser attempt', async provider => {
  vi.stubGlobal('crypto', webcrypto)
  const exchange = vi.fn()
  vi.stubGlobal('fetch', exchange)
  let cancel!: () => void
  const attempt = new Promise<null>(resolve => { cancel = () => resolve(null) })
  const postMessage = vi.fn(input => {
    if (input.action === 'cancel') cancel()
    return attempt
  })
  vi.stubGlobal('classyDesktopSignIn', { postMessage })
  vi.stubGlobal('classyManageHosts', vi.fn())
  vi.stubGlobal('classyLocal', vi.fn())
  render(<SignInPage methods={{ email: true, google: true, github: true }} />)
  const button = screen.getByRole('button', { name: 'Sign in with ' + provider })
  const server = screen.getByRole<HTMLButtonElement>('button', { name: /Manage servers/ })
  const local = screen.getByRole<HTMLButtonElement>('button', { name: 'Open local files' })
  fireEvent.click(button)
  await screen.findByText('Waiting for browser…')
  expect(button.hasAttribute('disabled')).toBe(true)
  expect([server.disabled, local.disabled]).toEqual([true, true])
  const { challenge } = postMessage.mock.calls[0][0]
  expect(challenge).toMatch(/^[a-f0-9]{64}$/)
  expect(postMessage).toHaveBeenCalledWith({ provider: provider.toLowerCase(), challenge })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false))
  expect([server.disabled, local.disabled]).toEqual([false, false])
  expect(postMessage).toHaveBeenLastCalledWith({ action: 'cancel', challenge })
  expect(exchange).not.toHaveBeenCalled()
})

it.each([
  ['Wrong sign-in handler.', /macOS can’t return/],
  ['Sign-in timed out. Please try again.', /Sign-in timed out/],
  ['Provider sign-in failed.', /Couldn’t sign in with Google/],
])('keeps %s visible until retry', async (message, display) => {
  vi.stubGlobal('crypto', webcrypto)
  const postMessage = vi.fn().mockRejectedValueOnce(new Error(message)).mockResolvedValue(null)
  vi.stubGlobal('classyDesktopSignIn', { postMessage })
  render(<SignInPage methods={{ email: true, google: true, github: true }} />)
  const button = screen.getByRole('button', { name: 'Sign in with Google' })
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toMatch(display)
  expect(button.hasAttribute('disabled')).toBe(false)
  fireEvent.click(button)
  await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('alert')).toBeNull()
})
