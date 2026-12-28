import './validation'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SignInStartup } from '@/features/auth/sign-in'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { applyTheme, readStoredTheme } from '@/lib/theme'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { Dialog } from '@/components/ui/dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { Toaster } from '@/components/ui/sonner'
import { LocalWorkspace } from '@/features/workspace/local/workspace'
import type { Destination, LocalAccount } from '@/features/workspace/local/copy-dialog'
import type { Intent } from '@/features/workspace/local/use-local-files'
import { connectFiles } from '@/features/workspace/local/files'
import { type DesktopHost, useServerName } from '@/lib/desktop'
import { Hosts, readServerName } from '../../hosts/hosts'
import { AboutEditor } from './about'
import { Drive, ServerConnections } from './drive'
import { controls, invoke } from './ipc'
import './style.css'

type Question = { id: string; action: 'upload' | 'discard' | 'quit' | 'reload'; paths: string[] }
type State = {
  screen: 'loading' | 'editor' | 'local'
  host: string
  attempt?: number
  incompatible?: boolean
  dark: boolean | null
  prompt?: Question
  connected?: boolean
  intent?: Intent
  overlay?: 'sync' | 'server' | 'about'
  workspace?: string
}

const disk = connectFiles({ postMessage: input => invoke('files', input.action, input) })
const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

function Local({ state, server }: { state: State; server: DesktopHost }) {
  const { resolvedTheme } = useTheme()
  const prompt = state.prompt
  const spaces = useQuery({
    queryKey: ['account', state.host, !!state.connected],
    enabled: !!state.connected,
    queryFn: () => invoke<LocalAccount>('settings', 'spaces'),
  })
  useEffect(() => { void controls('theme', { dark: resolvedTheme === 'dark' }) }, [resolvedTheme])
  return (
    <LocalWorkspace disk={disk} account={spaces.data} intent={state.intent}
      close={prompt?.action === 'discard' ? {
        id: prompt.id, answer: allow => controls('answer', { id: prompt.id, allow }),
      } : undefined}
      accountPending={!!state.connected && spaces.isPending}
      workspace={path => controls('workspace', { path })}
      signOut={() => controls('signOut')}
      server={server}
      destination={workspace => invoke<Destination>('settings', 'destination', {
        workspace, origin: state.host, owner: spaces.data?.user,
      })}
    />
  )
}

function ExitPrompt({ question }: { question: Question }) {
  const action = question.action === 'quit' ? 'Quit' : 'Reload'
  const answer = (allow: boolean) => void controls('answer', { id: question.id, allow })
  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={() => answer(false)}>
        <AlertDialogHeader>
          <AlertDialogTitle>{action} with pending changes?</AlertDialogTitle>
          <AlertDialogDescription>
            You could lose unsaved edits or interrupt an upload in the connected workspace.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => answer(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => answer(true)}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function UploadPrompt({ question, host }: { question: Question; host: string }) {
  const answer = (allow: boolean) => void controls('answer', { id: question.id, allow })
  return (
    <AlertDialog open>
      <AlertDialogContent onEscapeKeyDown={() => answer(false)}>
        <AlertDialogHeader>
          <AlertDialogTitle>Upload these files?</AlertDialogTitle>
          <AlertDialogDescription>The files will be sent to this server. People with access to the destination can see them.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="max-h-[44svh] space-y-1 overflow-y-auto rounded-lg border p-3 text-sm wrap-anywhere">
          <p className="font-medium">{host}</p>
          {question.paths.map((path, index) => (
            <p key={index} className="text-muted-foreground">{path}</p>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => answer(false)}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => answer(true)}>Upload</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function Startup({ state, server, failed }: { state: State; server: DesktopHost; failed: boolean }) {
  const { attempt, host } = state
  const [connection, setConnection] = useState<{ attempt?: number; status: 'failed' | 'retrying' }>()
  const status = connection?.attempt === attempt ? connection?.status : undefined

  useEffect(() => {
    const hostname = host && new URL(host).hostname
    const disconnect = () => setConnection({ attempt, status: 'failed' })
    function offline() {
      if (hostname !== 'localhost' && hostname !== '127.0.0.1') disconnect()
    }
    if (!navigator.onLine) offline()
    const timer = setTimeout(disconnect, 8000)
    window.addEventListener('offline', offline)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('offline', offline)
    }
  }, [attempt, host])

  function retry() {
    setConnection({ attempt, status: 'retrying' })
    void controls('retry').catch(() => setConnection({ attempt, status: 'failed' }))
  }

  const unavailable = status !== 'retrying' && (state.incompatible || failed || status === 'failed')
  return (
    <SignInStartup
      server={server}
      local={() => controls('local')}
      status={unavailable ? 'failed' : 'loading'}
      retry={retry}
    />
  )
}

function Editor() {
  const [state, setState] = useState<State>({ screen: 'loading', host: '', dark: null })
  const [failed, setFailed] = useState(false)
  const label = useServerName(state.host, readServerName)

  useEffect(() => {
    const receive = (event: Event) => {
      const next = (event as CustomEvent<State>).detail
      setFailed(false)
      setState(previous => ({
        ...next,
        intent: next.intent ?? (next.screen === 'local' ? previous.intent : undefined),
      }))
      if (next.screen !== 'loading') {
        try { localStorage.setItem('classy:last-workspace', next.screen) } catch { /* Session only. */ }
      }
    }
    window.addEventListener('classy-controls', receive)
    let local = false
    try { local = localStorage.getItem('classy:last-workspace') === 'local' } catch { /* Session only. */ }
    void controls('start', { local, dark: document.documentElement.classList.contains('dark') }).catch(() => setFailed(true))
    return () => window.removeEventListener('classy-controls', receive)
  }, [])

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-overlay', state.screen === 'editor')
    if (state.screen === 'local') applyTheme(readStoredTheme())
    else if (state.dark !== null) applyTheme(state.dark ? 'dark' : 'light')
  }, [state.dark, state.screen])

  useLayoutEffect(() => { window.scrollTo(0, 0) }, [state.screen])

  const server = { origin: state.host, ...label, open: () => controls('server') }
  const close = () => void controls('close')
  return (
    <>
      {state.screen === 'local' && <ThemeProvider defaultTheme={readStoredTheme()}><Local state={state} server={server} /><Toaster /></ThemeProvider>}
      {state.screen === 'loading' && (
        <>
          <Toaster theme={state.dark === null ? readStoredTheme() : state.dark ? 'dark' : 'light'} />
          <Startup state={state} failed={failed} server={server} />
        </>
      )}
      {state.overlay === 'about' && <AboutEditor close={close} />}
      {state.overlay === 'server' && (
        <Dialog open onOpenChange={open => { if (!open) close() }}><Hosts onClose={close}><ServerConnections /></Hosts></Dialog>
      )}
      {state.overlay === 'sync' && state.workspace && <Drive workspace={state.workspace} close={close} />}
      {(state.prompt?.action === 'quit' || state.prompt?.action === 'reload') && <ExitPrompt question={state.prompt} />}
      {state.prompt?.action === 'upload' && <UploadPrompt question={state.prompt} host={state.host} />}
    </>
  )
}

Object.assign(window, { classyAbout: () => controls('about') })
applyTheme(readStoredTheme())
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><TooltipProvider><Editor /></TooltipProvider></QueryClientProvider>,
)
