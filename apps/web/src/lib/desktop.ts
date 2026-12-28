import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { matchesShortcut } from './editor/shortcuts'

type SyncStatus = 'connected' | 'paused' | 'attention' | 'stopped' | 'offline' | null
type LocalCommand = 'file' | 'folder' | 'preferences' | 'newNote'
type Desktop = Window & {
  classyDownload?: (name: string, text: string) => Promise<void>
  classyLocal?: (command?: LocalCommand) => Promise<void>
  classyManageHosts?: () => Promise<void>
  classyServerName?: () => Promise<string | null>
  classyNativeAbout?: boolean
  classyPendingWork?: (pending: boolean) => Promise<void>
  classyAbout?: () => Promise<void>
  classySync?: (workspace: string) => Promise<void>
  classySyncStatus?: (workspace: string) => Promise<SyncStatus>
}

export function desktop() {
  return typeof window === 'undefined' ? undefined : window as Desktop
}

export type DesktopHost = {
  origin: string
  name?: string
  loadingName?: boolean
  open: () => Promise<void>
}

export const cloudOrigin = 'https://app.classy.md'

export function serverName(origin: string, name?: string) {
  return origin === cloudOrigin ? 'Classy Cloud' : name
}

export function useServerName(origin: string, read?: (origin: string) => Promise<string | null>) {
  const [saved, setSaved] = useState<{ origin: string; name?: string }>()
  useEffect(() => {
    if (!read || !origin || origin === cloudOrigin) return
    // Show the address if the desktop name lookup stalls. A late name can still replace it.
    const fallback = window.setTimeout(() => setSaved({ origin }), 250)
    let request = 0
    const refresh = async () => {
      const current = ++request
      const name = await read(origin).catch(() => null)
      if (request !== current) return
      window.clearTimeout(fallback)
      setSaved({ origin, name: name ?? undefined })
    }
    void refresh()
    window.addEventListener('classy-server', refresh)
    return () => {
      request++
      window.clearTimeout(fallback)
      window.removeEventListener('classy-server', refresh)
    }
  }, [origin, read])
  return {
    name: saved?.origin === origin ? saved.name : undefined,
    loadingName: !!read && origin !== cloudOrigin && saved?.origin !== origin,
  }
}

export function useDesktopHost(): DesktopHost | undefined {
  const app = desktop()
  const origin = app?.location.origin ?? ''
  const label = useServerName(origin, app?.classyServerName)
  if (app?.classyManageHosts) return { origin, open: app.classyManageHosts, ...label }
}

export function listenForDesktopSettings(navigate: (href: string) => void, signOut: () => void) {
  const local = desktop()?.classyLocal
  if (!local) return
  const onNavigate = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') return
    const path = event.detail
    if (/^\/(?:settings\/(?:account|connections|workspaces(?:\/[\w-]+)?|preferences|exports)|[\w-]+(?:\/(?:files|notes)\/[\w-]+)?)$/.test(path)) {
      navigate(path)
    }
  }
  const keyboard = (event: KeyboardEvent) => {
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
    const command = matchesShortcut(event, 'openFile') ? 'file'
      : matchesShortcut(event, 'openFolder') ? 'folder'
      : matchesShortcut(event, 'preferences') ? 'preferences'
      : matchesShortcut(event, 'newNote') && (location.pathname === '/login' || location.pathname.startsWith('/settings/')) ? 'newNote' : null
    if (!command) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (command === 'preferences' && window.location.pathname !== '/login') navigate('/settings/preferences')
    else void local(command)
  }
  const onDropError = (event: Event) => {
    const reason = event instanceof CustomEvent ? event.detail : null
    toast.error(reason === 'tooLarge' ? 'The dropped files are too large to upload.'
      : reason === 'missing' ? 'The dropped file is no longer available.'
        : 'Couldn’t open the dropped files. Try again.')
  }
  window.addEventListener('classy-drop-error', onDropError)
  window.addEventListener('classy-sign-out', signOut)
  window.addEventListener('classy-navigate', onNavigate)
  window.addEventListener('keydown', keyboard, true)
  return () => {
    window.removeEventListener('classy-drop-error', onDropError)
    window.removeEventListener('classy-sign-out', signOut)
    window.removeEventListener('classy-navigate', onNavigate)
    window.removeEventListener('keydown', keyboard, true)
  }
}
