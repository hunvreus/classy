import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'

import { SignInStartup } from '@/features/auth/sign-in'
import { desktop, useDesktopHost } from '@/lib/desktop'
import { Dialog } from '@/components/ui/dialog'
import { Toaster } from '@/components/ui/sonner'
import { readStoredTheme } from '@/lib/theme'
import { Hosts, openFooterLink, readServerName } from './hosts'
import { SignInForm } from '@/features/auth/sign-in-page'
import { type AuthMethods, parseAuthMethods } from '@/lib/auth/config'
import './style.css'
import './theme'

async function read(path: string, signal: AbortSignal) {
  const response = await fetch('/api/navigation/' + path, { signal, cache: 'no-store', redirect: 'manual' })
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw new Error('Invalid sign-in response')
  }
  return response.json() as Promise<unknown>
}

async function connect(signal: AbortSignal): Promise<AuthMethods | null> {
  const session = await read('session', signal)
  if (session !== null) {
    if (typeof session === 'object' && 'user' in session && session.user) return null
    throw new Error('Invalid session')
  }
  return parseAuthMethods(await read('auth-methods', signal))
}

const root = document.getElementById('root')!
const ticket = root.dataset.hostTicket
delete root.dataset.hostTicket

const native = desktop()!
native.classyManageHosts = async () => { window.dispatchEvent(new Event('classy-manage-servers')) }
native.classyServerName = () => readServerName(location.origin, ticket)

function openPolicy(url: string) {
  void openFooterLink(url, ticket).catch(() => toast.error('Couldn’t open the link.'))
}

function Login() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener('classy-manage-servers', show)
    return () => window.removeEventListener('classy-manage-servers', show)
  }, [])

  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<AuthMethods | 'loading' | 'opening' | 'failed'>('loading')
  const server = useDesktopHost()
  const redirect = new URLSearchParams(location.search).get('redirect') === '/settings/connections'
    ? '/settings/connections' : '/'

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    let active = true
    void connect(controller.signal).then(methods => {
      if (!active) return
      if (methods) setState(methods)
      else setState('opening')
    }).catch(() => {
      if (active) setState('failed')
    }).finally(() => {
      clearTimeout(timeout)
    })
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [attempt])

  useEffect(() => {
    if (state === 'opening' && !open) location.replace(redirect)
  }, [state, open, redirect])

  function retry() {
    setState('loading')
    setAttempt(value => value + 1)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {typeof state === 'object' ? (
        <SignInForm
          server={server}
          openFooterLink={openPolicy}
          methods={state}
          redirect={redirect}
        />
      ) : (
        <SignInStartup
          server={server}
          openFooterLink={openPolicy}
          status={state}
          retry={retry}
        />
      )}
      {open && <Hosts ticket={ticket} onClose={() => setOpen(false)} />}
    </Dialog>
  )
}

createRoot(root).render(<><Toaster theme={readStoredTheme()} /><Login /></>)
