import nodemailer from 'nodemailer'
import { Resend } from 'resend'

import { buildOtpEmailMessage } from '@/server/email/otp'

export { buildOtpEmailMessage }

type EmailPayload = {
  idempotencyKey?: string
  to: string
  subject: string
  html: string
  text: string
}

function getEmailProvider() {
  const provider = process.env.EMAIL_PROVIDER?.trim().toLocaleLowerCase()
  return provider && provider.length > 0 ? provider : 'resend'
}

export function isEmailConfigured() {
  const env = process.env
  if (!env.EMAIL_FROM || !env.EMAIL_PROVIDER) return false
  if (getEmailProvider() === 'resend') return Boolean(env.RESEND_API_KEY)
  return getEmailProvider() === 'smtp' && Boolean(env.SMTP_HOST && env.SMTP_PORT && env.SMTP_USER && env.SMTP_PASS)
}

export async function sendEmail({ idempotencyKey, to, subject, html, text }: EmailPayload) {
  const from = process.env.EMAIL_FROM

  if (!from) {
    throw new Error('EMAIL_FROM is not configured.')
  }

  if (getEmailProvider() === 'resend') {
    const apiKey = process.env.RESEND_API_KEY

    if (!apiKey) {
      throw new Error('RESEND_API_KEY is not configured.')
    }

    const resend = new Resend(apiKey)
    const { error } = await resend.emails.send({ from, to, subject, html, text }, { idempotencyKey })
    if (error) throw new Error('Email delivery failed')
    return
  }

  if (getEmailProvider() === 'smtp') {
    const host = process.env.SMTP_HOST
    const port = Number(process.env.SMTP_PORT)
    const user = process.env.SMTP_USER
    const pass = process.env.SMTP_PASS

    if (!host || !port || !user || !pass) {
      throw new Error('SMTP credentials are incomplete.')
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user, pass },
    })

    await transporter.sendMail({ from, to, subject, html, text })
    return
  }

  throw new Error('No email provider is configured.')
}

export async function sendOtpEmail(email: string, otp: string) {
  const message = await buildOtpEmailMessage(email, otp)

  await sendEmail({
    to: email,
    subject: message.subject,
    html: message.html,
    text: message.text,
  })
}
