import { HttpError } from '@/lib/http'
import { replay, syncOtherDrafts, type ReviewDraft } from '@/lib/offline/drafts'
import { offlineText, read } from '@/lib/offline/journal'
import { measurePerf, timePerf } from '@/lib/perf'
import type { Note } from '@/lib/workspace/types'
import { loadCollabSession, sessionFailure, type CollabSession } from './api'
import { takeWriter, type Writer, type WriterScope } from './writer'

type Source =
  | { kind: 'resumed'; session: Extract<CollabSession, { locked: false }>; writer: Writer }
  | { kind: 'session'; session: CollabSession; copy: string | null }
  | { kind: 'retained'; text: string; retryOnNetwork: boolean }
  | { kind: 'offline' }
  | { kind: 'locked'; reason: 'login' | 'denied' }

type Request = {
  scope?: WriterScope | null
  note: Note
  userId: string
  openSession: (signal: AbortSignal) => Promise<CollabSession>
  signal: AbortSignal
  recheck?: (signal: AbortSignal) => Promise<void>
  review: ReviewDraft
}

// Only the final checkpoint can be bound. Publication may advance the head
// or change access, so its caller must not reuse the pre-replay credentials.
export async function recoverNote({ scope = null, note, userId, signal, recheck, review, openSession }: Request): Promise<Source> {
  const noteId = note.id
  const load = () => recheck ? loadCollabSession(noteId, userId, true) : openSession(signal)
  try {
    if (recheck) await recheck(signal)
    signal.throwIfAborted()
    let session = await timePerf('workspace.note.collab-query', { noteId }, load)
    signal.throwIfAborted()
    measurePerf('workspace.note.collab-ready', 'workspace.note.select', { noteId })
    const writer = takeWriter(scope, note, userId, recheck ? undefined : session)
    if (writer && !session.locked) return { kind: 'resumed', writer, session }
    if (!session.locked && !session.offline) {
      let published
      try {
        published = await replay(userId, noteId, session.initialState, review)
      } catch (error) {
        signal.throwIfAborted()
        if (sessionFailure(error) === 'login') throw error
        const text = await offlineText(userId, noteId).catch(() => null)
        // A dismissed review needs an explicit Retry. Only transport loss
        // should trigger another attempt automatically.
        const retryOnNetwork = error instanceof HttpError && error.status === 503 && !!error.cause
        return { kind: 'retained', text: text ?? note.content, retryOnNetwork }
      }
      signal.throwIfAborted()
      if (published) session = await loadCollabSession(noteId, userId, true)
      signal.throwIfAborted()
    }
    if (session.offline && recheck) return { kind: 'offline' }
    const copy = session.locked ? read(userId, noteId)?.text ?? null :
      session.offline ? await offlineText(userId, noteId) : null
    return { kind: 'session', session, copy }
  } catch (error) {
    if (!signal.aborted) takeWriter(scope, note, userId)
    const reason = sessionFailure(error)
    return reason ? { kind: 'locked', reason } : { kind: 'offline' }
  }
}

export function waitForServer(userId: string, pending: () => boolean, reopen: () => void) {
  const controller = new AbortController()
  const { signal } = controller
  let checking = false
  const timer = setInterval(check, 2500)
  window.addEventListener('online', check, { signal })

  function stop() {
    clearInterval(timer)
    controller.abort()
  }

  async function check() {
    if (checking || pending() || !navigator.onLine) return
    checking = true
    try {
      const response = await fetch('/api/navigation/session', { cache: 'no-store', signal })
      if (!response.ok) return
      const current = await response.json()
      if (signal.aborted || pending() || !navigator.onLine) return
      stop()
      if (current?.user?.id !== userId) {
        window.location.reload()
        return
      }
      void syncOtherDrafts()
      reopen()
    } catch {
      // The browser can be online before the server is reachable.
    } finally {
      checking = false
    }
  }

  return stop
}
