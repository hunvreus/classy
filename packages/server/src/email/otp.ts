import { render } from '@react-email/render'

export async function buildOtpEmailMessage(email: string, otp: string) {
  const subject = `Your temporary code is ${otp}`
  const { OtpEmailTemplate } = await import('@/server/email/otp-template')
  const html = await render(
    OtpEmailTemplate({
      preview: subject,
      otp,
      to: email,
    }),
  )

  return {
    subject,
    html,
    text: `Your temporary code is ${otp}

Sign in to Classy

Enter this temporary verification code to continue:

${otp}

This code will expire in 5 minutes.

This email was intended for ${email}. If you think this is a mistake, you can safely ignore this email.`,
  }
}
