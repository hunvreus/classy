import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildOtpEmailMessage } from '@/server/email/service'
import { bindings } from '../../apps/worker/src/product/bindings'
import { isEmailConfigured, sendEmail, sendOtpEmail } from '../../apps/worker/src/product/email'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const from = 'signin@classy.test'
const to = 'reader@example.test'
const message = { to, subject: 'Invitation', html: '<p>Join</p>', text: 'Join' }

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
  vi.stubEnv('EMAIL_FROM', from)
  vi.stubEnv('EMAIL_PROVIDER', 'cloudflare')
  vi.stubEnv('BETTER_AUTH_URL', 'https://notes.example.test')
  vi.stubEnv('RESEND_API_KEY', undefined)
})

afterEach(() => {
  delete bindings.EMAIL
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('sends sign-in codes and formatted messages through the selected binding', async () => {
  vi.stubEnv('EMAIL_PROVIDER', ' Cloudflare ')
  vi.stubEnv('EMAIL_FROM', ' ' + from + ' ')
  const send = vi.fn()
  bindings.EMAIL = { send }
  expect(isEmailConfigured()).toBe(true)
  await sendOtpEmail(to, '123456')
  const { html, text } = await buildOtpEmailMessage(to, '123456')
  expect(html).toContain('src="https://notes.example.test/assets/email-logo.png"')
  expect(html).toMatch(/123456.*5 minutes/s)
  expect(text).toMatch(/123456.*5 minutes/s)
  expect(send).toHaveBeenCalledWith({
    from, to, subject: 'Your Classy sign-in code', html, text,
  })
  await sendEmail({ ...message, idempotencyKey: 'job' })
  expect(send).toHaveBeenLastCalledWith({ ...message, from })
  send.mockRejectedValueOnce(new Error('Sender unavailable'))
  await expect(sendEmail(message)).rejects.toThrow('Sender unavailable')
  expect(fetch).not.toHaveBeenCalled()
})

it('hides email sign-in without a binding or sender and never switches providers on failure', async () => {
  vi.stubEnv('RESEND_API_KEY', 'unused')
  expect(isEmailConfigured()).toBe(false)
  await expect(sendEmail(message)).rejects.toThrow('Email is not configured')
  bindings.EMAIL = { send: vi.fn() }
  vi.stubEnv('EMAIL_FROM', undefined)
  expect(isEmailConfigured()).toBe(false)
  await expect(sendEmail(message)).rejects.toThrow('Email is not configured')
  expect(fetch).not.toHaveBeenCalled()
})

it('preserves Resend delivery and retry keys when a binding is also present', async () => {
  bindings.EMAIL = { send: vi.fn() }
  vi.stubEnv('EMAIL_PROVIDER', 'resend')
  expect(isEmailConfigured()).toBe(false)
  vi.stubEnv('RESEND_API_KEY', 'fixture')
  expect(isEmailConfigured()).toBe(true)
  fetch.mockResolvedValueOnce(new Response())
  await sendEmail({ ...message, idempotencyKey: 'job' })
  expect(fetch).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({
    headers: expect.objectContaining({ 'Idempotency-Key': 'job', Authorization: 'Bearer fixture' }),
    body: JSON.stringify({ ...message, from }),
  }))
  expect(bindings.EMAIL.send).not.toHaveBeenCalled()
})
