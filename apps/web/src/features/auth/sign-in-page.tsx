import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { SignIn } from '@/features/auth/sign-in'
import { type BrowserWait, signInWithProvider } from '@/lib/auth/social'
import type { AuthMethods } from '@/lib/auth/config'
import { maskInviteEmail } from '@/lib/invites/email'
import { normalizeRedirectTarget } from '@/lib/auth/redirect'
import { type DesktopHost, useDesktopHost } from '@/lib/desktop'

type SignInPageProps = {
  methods: AuthMethods
  openFooterLink?: (url: string) => void
  redirect?: string
  inviteEmail?: string
}

export function SignInPage(props: SignInPageProps) {
  const server = useDesktopHost()
  return <SignInForm {...props} server={server} />
}

export function SignInForm({ methods, redirect, inviteEmail, openFooterLink, server }: SignInPageProps & { server?: DesktopHost }) {
  const [socialError, setSocialError] = useState('')
  const [browserWait, setBrowserWait] = useState<BrowserWait | null>(null)
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [step, setStep] = useState<'email' | 'otp'>('email')
  const [pending, setPending] = useState<null | 'email' | 'otp' | 'github' | 'google'>(null)

  const redirectTarget = normalizeRedirectTarget(redirect)

  async function handleSocialSignIn(provider: 'google' | 'github') {
    setSocialError('')
    setPending(provider)

    try {
      if (await signInWithProvider(provider, redirectTarget, setBrowserWait) === false) setPending(null)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message === 'Wrong sign-in handler.') {
        setSocialError('macOS can’t return to this app. Quit and reopen Classy.')
      } else if (message === 'Sign-in timed out. Please try again.') {
        setSocialError('Sign-in timed out. Please try again.')
      } else {
        setSocialError(`Couldn’t sign in with ${provider === 'google' ? 'Google' : 'GitHub'}. Please try again.`)
      }
      setPending(null)
    }
  }

  async function sendOtp() {
    setSocialError('')
    const normalizedEmail = email.trim().toLocaleLowerCase()
    if (!normalizedEmail) {
      toast.error('Enter your email address.')
      return
    }

    if (inviteEmail && maskInviteEmail(normalizedEmail) !== inviteEmail) {
      toast.error('Use the email address that received this invitation.')
      return
    }
    setPending('email')

    try {
      const { authClient } = await import('@/lib/auth/client')
      const result = await authClient.emailOtp.sendVerificationOtp({
        email: normalizedEmail,
        type: 'sign-in',
      })

      if (result.error) {
        toast.error(result.error.message ?? 'Unable to send sign-in code.')
        return
      }

      setPending(null)
      setEmail(normalizedEmail)
      setOtp('')
      setStep('otp')
    } catch {
      toast.error('Unable to send sign-in code.')
    } finally {
      setPending(null)
    }
  }

  async function verifyOtp() {
    if (otp.length !== 6) {
      toast.error('Enter the 6-digit code.')
      return
    }

    setPending('otp')

    try {
      const { authClient } = await import('@/lib/auth/client')
      const result = await authClient.signIn.emailOtp({
        email,
        otp,
      })

      if (result.error) {
        toast.error(result.error.message ?? 'Unable to verify code.')
        setPending(null)
        return
      }

      window.location.assign(redirectTarget)
    } catch {
      toast.error('Unable to verify code.')
      setPending(null)
    }
  }

  async function handleEmailSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending !== null || !methods.email) return

    if (step === 'email') {
      await sendOtp()
      return
    }

    await verifyOtp()
  }

  return (
    <SignIn
      cancelBrowser={browserWait?.cancel}
      error={socialError ? (
        <Alert variant="destructive"><AlertDescription>{socialError}</AlertDescription></Alert>
      ) : null}
      busy={pending !== null}
      email={email}
      emailLabel={email}
      inviteEmail={inviteEmail}
      otp={otp}
      pending={pending}
      step={step}
      onEmailChange={setEmail}
      onGitHubSignIn={() => handleSocialSignIn('github')}
      onGoogleSignIn={() => handleSocialSignIn('google')}
      onOtpChange={setOtp}
      onResetEmail={() => {
        setStep('email')
        setOtp('')
      }}
      onResendOtp={() => void sendOtp()}
      onSubmit={handleEmailSubmit}
      methods={methods}
      server={server}
      openFooterLink={openFooterLink}
    />
  )
}
