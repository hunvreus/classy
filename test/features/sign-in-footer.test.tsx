// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SignInPage } from '@/features/auth/sign-in-page'
import { parseAuthMethods } from '@/lib/auth/config'

vi.mock('@/lib/auth/client', () => ({ authClient: {} }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const methods = parseAuthMethods({
  email: true, google: false, github: false,
  footer: '<b>Team</b> [Rules](https://example.org/rules)',
})

it('shows the built-in policy links on Classy Cloud and ignores server copy', () => {
  vi.stubGlobal('location', new URL('https://app.classy.md/login'))
  render(<SignInPage methods={methods} />)
  expect(document.querySelector('[data-sign-in-form] p')?.textContent)
    .toBe('By continuing, you agree to our Terms of Service and Privacy Policy.')
  expect(screen.getByRole('link', { name: 'Terms of Service' }).getAttribute('href')).toBe('https://classy.md/terms')
  expect(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('https://classy.md/privacy')
  expect(screen.queryByText(/Team/)).toBeNull()
  expect(screen.queryByRole('button', { name: /Manage servers/ })).toBeNull()
})

it.each(['http://localhost:3210', 'https://notes.test', 'https://app.classy.md.example.org'])(
  'omits Classy policies on the web at %s', origin => {
    vi.stubGlobal('location', new URL(origin))
    render(<SignInPage methods={methods} />)
    expect(document.querySelector('[data-sign-in-form] p')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  },
)

it('opens only the two built-in links through the desktop app even on a custom server', () => {
  const open = vi.fn()
  vi.stubGlobal('location', new URL('https://notes.test'))
  vi.stubGlobal('classyManageHosts', vi.fn())
  render(<SignInPage methods={methods} openFooterLink={open} />)
  expect(screen.getAllByRole('link')).toHaveLength(2)
  expect(document.querySelectorAll('[data-sign-in-form] p a')).toHaveLength(2)
  for (const link of screen.getAllByRole('link')) fireEvent.click(link)
  expect(open.mock.calls).toEqual([['https://classy.md/terms'], ['https://classy.md/privacy']])
  expect(screen.getByRole('button', { name: /Manage servers/ }).textContent).toBe('notes.test')
})
