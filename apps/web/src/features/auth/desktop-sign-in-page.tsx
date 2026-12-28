import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { SignInLayout } from './sign-in'

function desktopResult() {
  const hash = window.top === window ? location.hash : ''
  const match = /^#(editor|drive)\/([a-f0-9]{64})\/([a-f0-9]{64}|failed)$/.exec(hash)
  if (!match) {
    return {
      title: 'Return to Classy',
      message: 'If you still need to sign in, start again in the app.',
      link: null,
    }
  }

  const [, client, challenge, code] = match
  const failed = code === 'failed'
  const app = client === 'editor' ? 'Classy Editor' : 'Classy Drive'
  return {
    title: failed ? 'Couldn’t sign in' : 'You’re signed in',
    message: failed ? `Return to ${app} to try again.` : `Once ${app} opens, you can close this tab.`,
    link: {
      app,
      href: `app.classy.${client}://sign-in?challenge=${challenge}&${failed ? 'error=failed' : 'code=' + code}`,
    },
  }
}

export function DesktopSignInPage() {
  const [{ title, message, link }, setResult] = useState(desktopResult)
  const open = useRef<HTMLAnchorElement>(null)

  useEffect(() => {
    if (location.hash) {
      // Clear the one-time code before leaving this tab. Reloading must not launch the app again.
      history.replaceState(history.state, '', location.pathname)
      open.current?.click()
    }
    if (!link) return
    const timer = setTimeout(() => setResult(result => ({ ...result, link: null })), 60_000)
    return () => clearTimeout(timer)
  }, [link])

  return (
    <SignInLayout>
      <div className="space-y-2 text-center">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-balance text-muted-foreground">{message}</p>
      </div>
      {link && (
        <Button asChild>
          <a ref={open} href={link.href} rel="noreferrer">Open {link.app}</a>
        </Button>
      )}
    </SignInLayout>
  )
}
