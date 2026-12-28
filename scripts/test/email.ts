// Only the isolated account integration builds resolve the mail adapter here.
export function isEmailConfigured() {
  return Boolean(process.env.TEST_MAIL_PORT)
}

export async function sendOtpEmail(email: string, otp: string) {
  const response = await fetch('http://127.0.0.1:' + process.env.TEST_MAIL_PORT, {
    method: 'POST', body: JSON.stringify({ email, otp }),
  })
  if (!response.ok) throw new Error('Mail capture failed')
}
export async function sendEmail(message: { to: string; subject: string; idempotencyKey?: string }) {
  const response = await fetch('http://127.0.0.1:' + process.env.TEST_MAIL_PORT, {
    method: 'POST', body: JSON.stringify(message),
  })
  if (!response.ok) throw new Error('Mail capture failed')
}
