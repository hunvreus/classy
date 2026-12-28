import type { WebsocketProvider } from 'y-websocket'
import { loadCollabSession, sessionFailure } from './api'

export type AccessChange = 'access' | 'login' | 'denied'

type Connection = {
  noteId: string
  userId: string
  expiresAt: string
  status: (issue: 'none' | 'offline') => void
  lock: (reason: AccessChange) => void
}

function accessChanged(event: CloseEvent | null) {
  if (!event) return false
  return [1008, 4001, 4401, 4403].includes(event.code) || /auth|token/i.test(event.reason)
}

// y-websocket owns network reconnection. Access changes end the binding
// entirely: an old Y.Doc must not sync a rejected edit back into a fresh room.
export function watchConnection(provider: WebsocketProvider, connection: Connection) {
  let stopped = false
  let refreshing = false
  let retries = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void refresh()
    }, delay)
  }

  function renewBefore(expiresAt: string) {
    schedule(Math.max(5_000, Date.parse(expiresAt) - Date.now() - 15_000))
  }

  function unavailable() {
    if (stopped) return
    connection.status('offline')
    if (!refreshing && retries === 0) retry()
  }

  function retry() {
    schedule(Math.min(5_000, 500 * 2 ** retries++))
  }

  function lock(reason: AccessChange) {
    stop()
    // A close notification is delivered before the provider schedules its retry.
    provider.shouldConnect = false
    connection.lock(reason)
    provider.disconnect()
  }

  async function refresh() {
    if (stopped || refreshing) return
    refreshing = true
    try {
      const latest = await loadCollabSession(connection.noteId, connection.userId)
      if (stopped) return
      if (latest.offline) return retry()
      if (latest.locked) return lock('access')
      provider.params = { ...provider.params, token: latest.token }
      retries = 0
      renewBefore(latest.expiresAt)
    } catch (error) {
      if (stopped) return
      const reason = sessionFailure(error)
      if (reason) return lock(reason)
      retry()
    } finally {
      refreshing = false
    }
  }

  function status({ status }: { status: string }) {
    if (status === 'connected') {
      connection.status('none')
      retries = 0
    } else if (status === 'disconnected') {
      unavailable()
    }
  }

  function closed(event: CloseEvent | null) {
    if (accessChanged(event)) lock('access')
  }

  function stop() {
    stopped = true
    clearTimeout(timer)
    provider.off('status', status)
    provider.off('connection-error', unavailable)
    provider.off('connection-close', closed)
  }

  provider.on('status', status)
  provider.on('connection-error', unavailable)
  provider.on('connection-close', closed)
  renewBefore(connection.expiresAt)
  return stop
}
