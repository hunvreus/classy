// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InvitePage } from '@/features/auth/invite-page'
import { HttpError } from '@/lib/http'

const api = vi.hoisted(() => ({ load: vi.fn(), send: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/http', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/http')>(), fetchJson: api.load }))
vi.mock('@/lib/auth/client', () => ({ authClient: { emailOtp: { sendVerificationOtp: api.send } }, signOut: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: api.error } }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('offers the configured provider without an email form on OAuth-only deployments', async () => {
  api.load.mockResolvedValue({ status: 'sign_in', maskedEmail: 'al**@example.org', methods: { google: true, github: false, email: false } })
  render(<InvitePage inviteId="invite" />)
  expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByText(/al\*\*@example.org/)).toBeTruthy()
})

it('warns about an obvious address mismatch before sending a code', async () => {
  api.load.mockResolvedValue({ status: 'sign_in', maskedEmail: 'al**@example.org', methods: { google: false, github: false, email: true } })
  render(<InvitePage inviteId="invite" />)
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'bea@example.org' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue with email' }))
  expect(api.send).not.toHaveBeenCalled()
  expect(api.error).toHaveBeenCalledWith(expect.stringMatching(/invitation/))
})

it('explains when the workspace has no remaining seats', async () => {
  api.load.mockResolvedValueOnce({ status: 'confirm', destinationPath: '/team' })
    .mockRejectedValueOnce(new HttpError(409, 'Add seats to this workspace.'))
  render(<InvitePage inviteId="invite" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Accept invitation' }))
  await waitFor(() => expect(api.error).toHaveBeenCalledWith('Add seats to this workspace.'))
})
