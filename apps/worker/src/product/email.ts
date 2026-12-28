import { buildOtpEmailMessage } from '@/server/email/otp'
import { bindings } from './bindings'

type Message = { idempotencyKey?: string, to: string, subject: string, html: string, text: string }

function transport() {
  const from = process.env.EMAIL_FROM?.trim()
  const provider = process.env.EMAIL_PROVIDER?.trim().toLowerCase()
  if (!from) return
  if (provider === 'cloudflare' && bindings.EMAIL) {
    return { from, binding: bindings.EMAIL }
  }
  if ((!provider || provider === 'resend') && process.env.RESEND_API_KEY) {
    return { from, key: process.env.RESEND_API_KEY }
  }
}

export function isEmailConfigured() {
  return Boolean(process.env.EMAIL_PROVIDER?.trim() && transport())
}

export async function sendEmail({ idempotencyKey, ...message }: Message) {
  const mail = transport()
  if (!mail) throw new Error('Email is not configured')
  const payload = { ...message, from: mail.from }
  if (mail.binding) {
    await mail.binding.send(payload)
    return
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + mail.key,
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error('Email delivery failed')
}

export async function sendOtpEmail(to: string, otp: string) {
  const { html, text } = await buildOtpEmailMessage(to, otp)
  await sendEmail({ to, subject: 'Your Classy sign-in code', html, text })
}
