import { useEffect, useEffectEvent, useRef } from 'react'
import { toast } from 'sonner'

import type { AuthMethods } from '@/lib/auth/config'
import { Computer, Loader2 as LoaderCircle } from '@/components/startup-icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { BrowserSignIn } from '@/features/auth/browser-sign-in'
import { OtpVerificationForm } from '@/features/auth/otp-verification-form'
import { DesktopServer } from '@/components/desktop-server'
import { SignInPolicies } from '@/features/auth/sign-in-footer'
import { desktop, type DesktopHost } from '@/lib/desktop'
import { cn } from '@/lib/utils'
import logo from '../../../../../public/assets/logo.svg?inline'

type LayoutProps = {
  children: React.ReactNode
  server?: DesktopHost
  serverDisabled?: boolean
  local?: () => Promise<void>
  busy?: boolean
}

export function SignInLayout({ children, server, serverDisabled, local, busy }: LayoutProps) {
  return (
    <main className="flex min-h-svh flex-col items-center bg-sidebar px-6" data-desktop-sign-in={server ? '' : undefined}>
      <div
        data-sign-in-form=""
        className={cn('my-auto flex w-full max-w-auth shrink-0 flex-col',
          server ? 'gap-4 py-4 [@media(max-height:440px)]:gap-2 [@media(max-height:440px)]:py-2' : 'gap-6 py-14')}
      >
        <img alt="Classy" className={cn('mx-auto size-12', !server && '-mb-2')} src={logo} />
        {local && (
          <>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void local()}>
              <Computer /> Open local files
            </Button>
            <hr className="border-border" />
          </>
        )}
        {children}
      </div>
      {server && (
        <footer className="@container flex w-full items-end justify-center">
          <DesktopServer server={server} disabled={serverDisabled} />
        </footer>
      )}
    </main>
  )
}

type SignInProps = {
  server?: DesktopHost
  error?: React.ReactNode
  cancelBrowser?: () => void
  busy: boolean
  email: string
  emailLabel: string
  inviteEmail?: string
  otp: string
  pending: 'email' | 'otp' | 'github' | 'google' | null
  step: 'email' | 'otp'
  onEmailChange: (value: string) => void
  onGitHubSignIn: () => void
  onGoogleSignIn: () => void
  onOtpChange: (value: string) => void
  onResetEmail: () => void
  onResendOtp: () => void
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  methods: AuthMethods
  openFooterLink?: (url: string) => void
}

// Warm the client on intent. Submission handles a failed download.
function prepareSignIn() {
  void import('@/lib/auth/client').catch(() => {})
}

const providers = [
  { id: 'google', title: 'Google', Icon: GoogleIcon, action: 'onGoogleSignIn' },
  { id: 'github', title: 'GitHub', Icon: GitHubIcon, action: 'onGitHubSignIn' },
] as const

function SignInOptions({ form, isDesktop }: { form?: SignInProps; isDesktop: boolean }) {
  const methods = form?.methods
  const email = isDesktop || methods?.email
  const social = providers.filter(({ id }) => isDesktop || methods?.[id])
  const emailDisabled = !methods?.email || form?.busy
  return (
    <>
      {!isDesktop && <h1 className="text-center text-lg font-semibold tracking-tight">Sign in to Classy</h1>}
      {form?.inviteEmail && (
        <p className="text-center text-sm wrap-anywhere text-muted-foreground">
          Sign in with {form.inviteEmail} to accept this invitation.
        </p>
      )}
      {email && (
        <form className="flex flex-col gap-3" onSubmit={form?.onSubmit}>
          <Input
            aria-label="Email address"
            className="bg-background"
            disabled={emailDisabled}
            onFocus={prepareSignIn}
            onChange={event => form?.onEmailChange(event.target.value)}
            placeholder="me@example.com"
            type="email"
            value={form?.email ?? ''}
          />
          <Button disabled={emailDisabled} type="submit">
            Continue with email
            {form?.pending === 'email' && <LoaderCircle data-icon="inline-end" className="ml-1 size-4 animate-spin" />}
          </Button>
        </form>
      )}
      {!isDesktop && email && social.length > 0 && <hr className="border-border" />}
      {social.length > 0 && (
        <div className="flex flex-col gap-3">
          {social.map(({ id, title, Icon, action }) => (
            <Button key={id} className="justify-center gap-3" disabled={form?.busy || !methods?.[id]}
              onFocus={prepareSignIn} onPointerEnter={prepareSignIn} onClick={form?.[action]} type="button" variant="outline">
              <Icon />
              <span>Sign in with {title}</span>
              {form?.pending === id && <LoaderCircle data-icon="inline-end" className="ml-1 size-4 animate-spin" />}
            </Button>
          ))}
        </div>
      )}
    </>
  )
}

// Keep the actual controls in the layout across the native-to-connected handoff.
function DesktopOptions({ form, children }: { form?: SignInProps; children?: React.ReactNode }) {
  const inactive = !form || !!children
  return (
    <section className="relative isolate" aria-label="Sign in to Classy">
      <div
        className={cn('flex flex-col gap-3', children && 'invisible')}
        inert={inactive}
        aria-hidden={inactive}
      >
        <SignInOptions form={form} isDesktop />
      </div>
      {children && (
        <div className="absolute inset-0 flex flex-col justify-center-safe overflow-y-auto">
          {children}
        </div>
      )}
    </section>
  )
}

function ConnectionToast({ failed, retry }: { failed: boolean; retry: () => void }) {
  const id = useRef<string | number | undefined>(undefined)
  const retryConnection = useEffectEvent(retry)

  useEffect(() => {
    const options = { id: id.current, duration: Infinity, dismissible: false }
    function connecting() {
      // Sonner merges updates by ID, including the previous Retry action.
      id.current = toast.loading('Connecting…', { ...options, action: undefined })
    }
    if (failed) {
      id.current = toast.error('Couldn’t connect', {
        ...options,
        action: (
          // Let Retry use the toast padding so the text still sets the height.
          <Button type="button" variant="destructive" size="xs" className="-my-1" onClick={() => retryConnection()}>
            Retry
          </Button>
        ),
      })
    } else if (id.current !== undefined) {
      connecting()
    } else {
      const timer = window.setTimeout(connecting, 500)
      return () => window.clearTimeout(timer)
    }
  }, [failed])

  useEffect(() => () => {
    if (id.current !== undefined) toast.dismiss(id.current)
  }, [])
  return null
}

export function SignInStartup({ server, local, status, retry, openFooterLink }: {
  server?: DesktopHost
  local?: () => Promise<void>
  status: 'loading' | 'failed' | 'opening'
  retry: () => void
  openFooterLink?: (url: string) => void
}) {
  return (
    <SignInLayout server={server} local={local}>
      {status !== 'opening' && <ConnectionToast failed={status === 'failed'} retry={retry} />}
      <DesktopOptions />
      <SignInPolicies isDesktop={!!server} openLink={openFooterLink} />
    </SignInLayout>
  )
}

export function SignIn(props: SignInProps) {
  const {
    error, cancelBrowser, busy, emailLabel, otp, pending, step, onOtpChange, onResetEmail,
    onResendOtp, onSubmit, methods, openFooterLink, server,
  } = props
  const hasAnyMethod = methods.email || methods.google || methods.github
  const local = desktop()?.classyLocal
  const waiting = cancelBrowser && <BrowserSignIn cancel={cancelBrowser} />
  const unavailable = !hasAnyMethod && <p role="status" className="text-center text-sm text-muted-foreground">No sign-in method is configured.</p>

  return (
    <SignInLayout server={server} serverDisabled={!!cancelBrowser} local={step === 'email' ? local : undefined} busy={busy}>
      {methods.email && step === 'otp' ? (
        <OtpVerificationForm
          busy={busy}
          emailLabel={emailLabel}
          otp={otp}
          pending={pending === 'otp'}
          submitLabel="Verify code"
          onChange={onOtpChange}
          onResend={onResendOtp}
          onSignInAnotherWay={onResetEmail}
          onSubmit={onSubmit}
        />
      ) : server ? (
        <DesktopOptions form={props}>{waiting || unavailable}</DesktopOptions>
      ) : hasAnyMethod && (
        <SignInOptions form={props} isDesktop={false} />
      )}
      {!server && (waiting || unavailable)}
      {error}
      <SignInPolicies isDesktop={!!server} openLink={openFooterLink} />
    </SignInLayout>
  )
}

function GoogleIcon() {
  return (
    <svg
      data-icon="inline-start"
      aria-hidden="true"
      className="size-4"
      viewBox="0 0 268.152 273.883"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id="google__a">
          <stop offset="0" stopColor="#0fbc5c" />
          <stop offset="1" stopColor="#0cba65" />
        </linearGradient>
        <linearGradient id="google__g">
          <stop offset=".231" stopColor="#0fbc5f" />
          <stop offset=".312" stopColor="#0fbc5f" />
          <stop offset=".366" stopColor="#0fbc5e" />
          <stop offset=".458" stopColor="#0fbc5d" />
          <stop offset=".54" stopColor="#12bc58" />
          <stop offset=".699" stopColor="#28bf3c" />
          <stop offset=".771" stopColor="#38c02b" />
          <stop offset=".861" stopColor="#52c218" />
          <stop offset=".915" stopColor="#67c30f" />
          <stop offset="1" stopColor="#86c504" />
        </linearGradient>
        <linearGradient id="google__h">
          <stop offset=".142" stopColor="#1abd4d" />
          <stop offset=".248" stopColor="#6ec30d" />
          <stop offset=".312" stopColor="#8ac502" />
          <stop offset=".366" stopColor="#a2c600" />
          <stop offset=".446" stopColor="#c8c903" />
          <stop offset=".54" stopColor="#ebcb03" />
          <stop offset=".616" stopColor="#f7cd07" />
          <stop offset=".699" stopColor="#fdcd04" />
          <stop offset=".771" stopColor="#fdce05" />
          <stop offset=".861" stopColor="#ffce0a" />
        </linearGradient>
        <linearGradient id="google__f">
          <stop offset=".316" stopColor="#ff4c3c" />
          <stop offset=".604" stopColor="#ff692c" />
          <stop offset=".727" stopColor="#ff7825" />
          <stop offset=".885" stopColor="#ff8d1b" />
          <stop offset="1" stopColor="#ff9f13" />
        </linearGradient>
        <linearGradient id="google__b">
          <stop offset=".231" stopColor="#ff4541" />
          <stop offset=".312" stopColor="#ff4540" />
          <stop offset=".458" stopColor="#ff4640" />
          <stop offset=".54" stopColor="#ff473f" />
          <stop offset=".699" stopColor="#ff5138" />
          <stop offset=".771" stopColor="#ff5b33" />
          <stop offset=".861" stopColor="#ff6c29" />
          <stop offset="1" stopColor="#ff8c18" />
        </linearGradient>
        <linearGradient id="google__d">
          <stop offset=".408" stopColor="#fb4e5a" />
          <stop offset="1" stopColor="#ff4540" />
        </linearGradient>
        <linearGradient id="google__c">
          <stop offset=".132" stopColor="#0cba65" />
          <stop offset=".21" stopColor="#0bb86d" />
          <stop offset=".297" stopColor="#09b479" />
          <stop offset=".396" stopColor="#08ad93" />
          <stop offset=".477" stopColor="#0aa6a9" />
          <stop offset=".568" stopColor="#0d9cc6" />
          <stop offset=".667" stopColor="#1893dd" />
          <stop offset=".769" stopColor="#258bf1" />
          <stop offset=".859" stopColor="#3086ff" />
        </linearGradient>
        <linearGradient id="google__e">
          <stop offset=".366" stopColor="#ff4e3a" />
          <stop offset=".458" stopColor="#ff8a1b" />
          <stop offset=".54" stopColor="#ffa312" />
          <stop offset=".616" stopColor="#ffb60c" />
          <stop offset=".771" stopColor="#ffcd0a" />
          <stop offset=".861" stopColor="#fecf0a" />
          <stop offset=".915" stopColor="#fecf08" />
          <stop offset="1" stopColor="#fdcd01" />
        </linearGradient>
        <linearGradient
          id="google__s"
          gradientUnits="userSpaceOnUse"
          x1="219.7"
          x2="254.467"
          xlinkHref="#google__a"
          y1="329.535"
          y2="329.535"
        />
        <radialGradient
          id="google__m"
          cx="109.627"
          cy="135.862"
          fx="109.627"
          fy="135.862"
          gradientTransform="matrix(-1.93688 1.043 1.45573 2.55542 290.525 -400.634)"
          gradientUnits="userSpaceOnUse"
          r="71.46"
          xlinkHref="#google__b"
        />
        <radialGradient
          id="google__n"
          cx="45.259"
          cy="279.274"
          fx="45.259"
          fy="279.274"
          gradientTransform="matrix(-3.5126 -4.45809 -1.69255 1.26062 870.8 191.554)"
          gradientUnits="userSpaceOnUse"
          r="71.46"
          xlinkHref="#google__c"
        />
        <radialGradient
          id="google__l"
          cx="304.017"
          cy="118.009"
          fx="304.017"
          fy="118.009"
          gradientTransform="matrix(2.06435 0 0 2.59204 -297.679 -151.747)"
          gradientUnits="userSpaceOnUse"
          r="47.854"
          xlinkHref="#google__d"
        />
        <radialGradient
          id="google__o"
          cx="181.001"
          cy="177.201"
          fx="181.001"
          fy="177.201"
          gradientTransform="matrix(-.24858 2.08314 2.96249 .33417 -255.146 -331.164)"
          gradientUnits="userSpaceOnUse"
          r="71.46"
          xlinkHref="#google__e"
        />
        <radialGradient
          id="google__p"
          cx="207.673"
          cy="108.097"
          fx="207.673"
          fy="108.097"
          gradientTransform="matrix(-1.2492 1.34326 -3.89684 -3.4257 880.501 194.905)"
          gradientUnits="userSpaceOnUse"
          r="41.102"
          xlinkHref="#google__f"
        />
        <radialGradient
          id="google__r"
          cx="109.627"
          cy="135.862"
          fx="109.627"
          fy="135.862"
          gradientTransform="matrix(-1.93688 -1.043 1.45573 -2.55542 290.525 838.683)"
          gradientUnits="userSpaceOnUse"
          r="71.46"
          xlinkHref="#google__g"
        />
        <radialGradient
          id="google__j"
          cx="154.87"
          cy="145.969"
          fx="154.87"
          fy="145.969"
          gradientTransform="matrix(-.0814 -1.93722 2.92674 -.11625 -215.135 632.86)"
          gradientUnits="userSpaceOnUse"
          r="71.46"
          xlinkHref="#google__h"
        />
        <filter
          id="google__q"
          colorInterpolationFilters="sRGB"
          height="1.116"
          width="1.097"
          x="-.048"
          y="-.058"
        >
          <feGaussianBlur stdDeviation="1.701" />
        </filter>
        <filter
          id="google__k"
          colorInterpolationFilters="sRGB"
          height="1.02"
          width="1.033"
          x="-.017"
          y="-.01"
        >
          <feGaussianBlur stdDeviation=".242" />
        </filter>
        <clipPath id="google__i" clipPathUnits="userSpaceOnUse">
          <path d="M371.378 193.24H237.083v53.438h77.167c-1.241 7.563-4.026 15.003-8.105 21.786-4.674 7.773-10.451 13.69-16.373 18.196-17.74 13.498-38.42 16.258-52.783 16.258-36.283 0-67.283-23.286-79.285-54.928-.484-1.149-.805-2.335-1.197-3.507a81.115 81.115 0 0 1-4.101-25.448c0-9.226 1.569-18.057 4.43-26.398 11.285-32.897 42.985-57.467 80.179-57.467 7.481 0 14.685.884 21.517 2.648a77.668 77.668 0 0 1 33.425 18.25l40.834-39.712c-24.839-22.616-57.219-36.32-95.844-36.32-30.878 0-59.386 9.553-82.748 25.7-18.945 13.093-34.483 30.625-44.97 50.985-9.753 18.879-15.094 39.8-15.094 62.294 0 22.495 5.35 43.633 15.103 62.337v.126c10.302 19.857 25.368 36.954 43.678 49.988 15.997 11.386 44.68 26.551 84.031 26.551 22.63 0 42.687-4.051 60.375-11.644 12.76-5.478 24.065-12.622 34.301-21.804 13.525-12.132 24.117-27.139 31.347-44.404 7.23-17.265 11.097-36.79 11.097-57.957 0-9.858-.998-19.87-2.689-28.968Z" />
        </clipPath>
      </defs>
      <g clipPath="url(#google__i)" transform="matrix(.95792 0 0 .98525 -90.174 -78.856)">
        <path
          d="M92.076 219.958c.148 22.14 6.501 44.983 16.117 63.424v.127c6.949 13.392 16.445 23.97 27.26 34.452l65.327-23.67c-12.36-6.235-14.246-10.055-23.105-17.026-9.054-9.066-15.802-19.473-20.004-31.677h-.17l.17-.127c-2.765-8.058-3.037-16.613-3.14-25.503Z"
          fill="url(#google__j)"
          filter="url(#google__k)"
        />
        <path
          d="M237.083 79.025c-6.456 22.526-3.988 44.421 0 57.161 7.457.006 14.64.888 21.45 2.647a77.662 77.662 0 0 1 33.424 18.25l41.88-40.726c-24.81-22.59-54.667-37.297-96.754-37.332Z"
          fill="url(#google__l)"
          filter="url(#google__k)"
        />
        <path
          d="M236.943 78.847c-31.67 0-60.91 9.798-84.871 26.359a145.533 145.533 0 0 0-24.332 21.15c-1.904 17.744 14.257 39.551 46.262 39.37 15.528-17.936 38.495-29.542 64.056-29.542l.07.002-1.044-57.335c-.048 0-.093-.004-.14-.004Z"
          fill="url(#google__m)"
          filter="url(#google__k)"
        />
        <path
          d="m341.475 226.379-28.268 19.285c-1.24 7.562-4.028 15.002-8.107 21.786-4.674 7.772-10.45 13.69-16.373 18.196-17.702 13.47-38.328 16.244-52.687 16.255-14.842 25.102-17.444 37.675 1.043 57.934 22.877-.016 43.157-4.117 61.046-11.796 12.931-5.551 24.388-12.792 34.761-22.097 13.706-12.295 24.442-27.503 31.769-45 7.327-17.497 11.245-37.282 11.245-58.734Z"
          fill="url(#google__n)"
          filter="url(#google__k)"
        />
        <path
          d="M234.996 191.21v57.498h136.006c1.196-7.874 5.152-18.064 5.152-26.5 0-9.858-.996-21.899-2.687-30.998Z"
          fill="#3086ff"
          filter="url(#google__k)"
        />
        <path
          d="M128.39 124.327c-8.394 9.119-15.564 19.326-21.249 30.364-9.753 18.879-15.094 41.83-15.094 64.324 0 .317.026.627.029.944 4.32 8.224 59.666 6.649 62.456 0-.004-.31-.039-.613-.039-.924 0-9.226 1.57-16.026 4.43-24.367 3.53-10.289 9.056-19.763 16.123-27.926 1.602-2.031 5.875-6.397 7.121-9.016.475-.997-.862-1.557-.937-1.908-.083-.393-1.876-.077-2.277-.37-1.275-.929-3.8-1.414-5.334-1.845-3.277-.921-8.708-2.953-11.725-5.06-9.536-6.658-24.417-14.612-33.505-24.216Z"
          fill="url(#google__o)"
          filter="url(#google__k)"
        />
        <path
          d="M162.099 155.857c22.112 13.301 28.471-6.714 43.173-12.977l-25.574-52.664a144.74 144.74 0 0 0-26.543 14.504c-12.316 8.512-23.192 18.9-32.176 30.72Z"
          fill="url(#google__p)"
          filter="url(#google__q)"
        />
        <path
          d="M171.099 290.222c-29.683 10.641-34.33 11.023-37.062 29.29a144.806 144.806 0 0 0 16.792 13.984c15.996 11.386 46.766 26.551 86.118 26.551.046 0 .09-.004.137-.004v-59.157l-.094.002c-14.736 0-26.512-3.843-38.585-10.527-2.977-1.648-8.378 2.777-11.123.799-3.786-2.729-12.9 2.35-16.183-.938Z"
          fill="url(#google__r)"
          filter="url(#google__k)"
        />
        <path
          d="M219.7 299.023v59.996c5.506.64 11.236 1.028 17.247 1.028 6.026 0 11.855-.307 17.52-.872v-59.748a105.119 105.119 0 0 1-17.477 1.461c-5.932 0-11.7-.686-17.29-1.865Z"
          fill="url(#google__s)"
          filter="url(#google__k)"
          opacity=".5"
        />
      </g>
    </svg>
  )
}

function GitHubIcon() {
  return (
    <svg data-icon="inline-start" aria-hidden="true" className="size-4" fill="none" viewBox="0 0 1024 1024">
      <path
        clipRule="evenodd"
        d="M8 0C3.58 0 0 3.58 0 8C0 11.54 2.29 14.53 5.47 15.59C5.87 15.66 6.02 15.42 6.02 15.21C6.02 15.02 6.01 14.39 6.01 13.72C4 14.09 3.48 13.23 3.32 12.78C3.23 12.55 2.84 11.84 2.5 11.65C2.22 11.5 1.82 11.13 2.49 11.12C3.12 11.11 3.57 11.7 3.72 11.94C4.44 13.15 5.59 12.81 6.05 12.6C6.12 12.08 6.33 11.73 6.56 11.53C4.78 11.33 2.92 10.64 2.92 7.58C2.92 6.71 3.23 5.99 3.74 5.43C3.66 5.23 3.38 4.41 3.82 3.31C3.82 3.31 4.49 3.1 6.02 4.13C6.66 3.95 7.34 3.86 8.02 3.86C8.7 3.86 9.38 3.95 10.02 4.13C11.55 3.09 12.22 3.31 12.22 3.31C12.66 4.41 12.38 5.23 12.3 5.43C12.81 5.99 13.12 6.7 13.12 7.58C13.12 10.65 11.25 11.33 9.47 11.53C9.76 11.78 10.01 12.26 10.01 13.01C10.01 14.08 10 14.94 10 15.21C10 15.42 10.15 15.67 10.55 15.59C13.71 14.53 16 11.53 16 8C16 3.58 12.42 0 8 0Z"
        fill="currentColor"
        fillRule="evenodd"
        transform="scale(64)"
      />
    </svg>
  )
}
