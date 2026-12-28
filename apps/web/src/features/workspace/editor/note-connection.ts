import { patchText } from '@classy/contracts/merge'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import type { CollabSession } from '@/lib/collab/api'
import { base64ToBytes } from '@/lib/collab/checkpoint'
import { watchConnection, type AccessChange } from '@/lib/collab/connection'
import { cacheSession, observeNote, type NoteChange } from '@/lib/collab/note-persistence'
import { recoverNote, waitForServer } from '@/lib/collab/note-recovery'
import { colorForUser } from '@/lib/collab/palette'
import { toCollabAwarenessUser } from '@/lib/collab/presence'
import type { JournalFailure } from '@/lib/offline/journal'
import type { ReviewDraft } from '@/lib/offline/drafts'
import { isOptimisticNoteId } from '@/lib/workspace/optimistic'
import type { Note } from '@/lib/workspace/types'
import { readRemotePresenceUsers, type PresenceUser } from './collab-utils'

type Binding =
  | { mode: 'snapshot' | 'locked'; content: string; ydoc: Y.Doc | null }
  | { mode: 'live'; content: string; ydoc: Y.Doc; provider: WebsocketProvider }

type Options = {
  userId: string
  openingSession: boolean
  openSession: (signal: AbortSignal) => Promise<CollabSession>
  recheck?: (signal: AbortSignal) => Promise<void>
  bind: (binding: Binding) => void
  review: (signal: AbortSignal) => ReviewDraft
  notices: {
    storageFull: () => void
    journal: (problem: JournalFailure | null) => void
    retained: (retry: () => void) => void
    readOnly: (review: () => void) => void
  }
  status: (issue: 'none' | 'offline' | 'service') => void
  presence: (users: PresenceUser[]) => void
  change: NoteChange
  reconnect: () => void
  lock: (reason: AccessChange | 'unsaved') => void
  offline: () => void
}

function createSocket(doc: Y.Doc, session: Extract<CollabSession, { locked: false }>, options: Options) {
  const provider = new WebsocketProvider(session.endpoint, session.room, doc, {
    connect: false, disableBc: true, params: { token: session.token },
  })
  const { awareness } = provider
  awareness.setLocalStateField('user', toCollabAwarenessUser(session.user, colorForUser(options.userId)))
  const update = () => options.presence(readRemotePresenceUsers(provider, options.userId))
  awareness.on('change', update)
  update()
  return {
    provider,
    disconnect() {
      awareness.off('change', update)
      provider.disconnect()
      options.presence([])
    },
    destroy() {
      awareness.off('change', update)
      awareness.setLocalState(null)
      provider.destroy()
    },
  }
}

// One connection owns one document. A suspended document can still journal
// edits. A rejected document must never connect to a different session.
export function connectNote(note: Note, options: Options) {
  const { userId, notices, status } = options
  const controller = new AbortController()
  const { signal } = controller
  const review = options.review(signal)
  let doc: Y.Doc | undefined
  let socket: ReturnType<typeof createSocket> | undefined
  let journal: ReturnType<typeof observeNote> | undefined
  let stopConnection: (() => void) | undefined
  let stopRecovery: (() => void) | undefined
  let preview: number | undefined
  let locked = false
  const pending = () => journal?.pending() ?? false

  function bind(state: Binding) {
    if (preview !== undefined) cancelAnimationFrame(preview)
    options.bind(state)
  }

  function disconnect() {
    stopConnection?.()
    stopConnection = undefined
    journal?.connected(false)
    socket?.disconnect()
  }

  function lock(reason: AccessChange) {
    if (signal.aborted || locked) return
    locked = true
    stopRecovery?.()
    disconnect()
    // Replacing the view here would destroy the only copy of the edit.
    if (pending()) return options.lock('unsaved')
    options.lock(reason)
    if (reason === 'access') options.reconnect()
  }

  function suspend() {
    if (locked || signal.aborted || stopRecovery) return
    disconnect()
    options.offline()
    status('offline')
    stopRecovery = waitForServer(userId, pending, options.reconnect)
  }

  function start(ydoc: Y.Doc, session: Extract<CollabSession, { locked: false }>) {
    const edits = observeNote(ydoc, note, userId, signal, options.change, notices.journal)
    journal = edits
    socket = createSocket(ydoc, session, options)
    const { provider } = socket
    bind({ mode: 'live', content: ydoc.getText('content').toString(), ydoc, provider })
    if (session.offline || !navigator.onLine) return suspend()
    stopConnection = watchConnection(provider, {
      noteId: note.id, userId, expiresAt: session.expiresAt, lock,
      status(issue) {
        edits.connected(issue === 'none')
        status(issue)
      },
    })
    provider.connect()
  }

  async function initialize() {
    const source = await recoverNote({ note, userId, signal, review, recheck: options.recheck, openSession: options.openSession })
    if (signal.aborted || locked) return
    if (source.kind === 'locked') return lock(source.reason)
    if (source.kind === 'offline') return suspend()
    if (source.kind === 'retained') {
      bind({ mode: 'locked', content: source.text, ydoc: null })
      if (source.retryOnNetwork) suspend()
      else status('service')
      notices.retained(() => { if (!signal.aborted && !locked) options.reconnect() })
      return
    }

    // Recovery can be waiting for the user to resolve a conflict. Replacing
    // the editor during that dialog would discard their proposed merge.
    window.addEventListener('offline', suspend, { signal, once: true })
    const { session, copy } = source
    cacheSession(note, session, userId, signal, notices.storageFull)
    doc = new Y.Doc()
    const initial = base64ToBytes(session.initialState)
    if (initial.length) Y.applyUpdate(doc, initial)
    const text = doc.getText('content')
    if (session.locked) {
      const content = text.toString()
      bind({ mode: 'locked', content, ydoc: doc })
      if (copy !== null && copy !== content) notices.readOnly(() => { void review(content, copy, true) })
      if (session.offline || !navigator.onLine) suspend()
      return
    }
    if (copy !== null) patchText(text, copy)
    start(doc, session)
  }

  status('none')
  // Avoid building two CodeMirror states before the first paint. Still show
  // a read-only snapshot if recovery needs to wait for a draft or the network.
  const snapshot = () => options.bind({ mode: note.deletedAt ? 'locked' : 'snapshot', content: note.content, ydoc: null })
  if (options.openingSession && !note.deletedAt) preview = requestAnimationFrame(snapshot)
  else snapshot()
  if (!note.deletedAt && !isOptimisticNoteId(note.id)) {
    void initialize().catch(suspend)
  }

  return {
    checkAccess(next: boolean) {
      if (note.locked !== next) lock('access')
    },
    dispose() {
      if (preview !== undefined) cancelAnimationFrame(preview)
      stopRecovery?.()
      stopConnection?.()
      // Shut down the transport before releasing the journal's writer lock.
      socket?.destroy()
      controller.abort()
      doc?.destroy()
      status('none')
      options.presence([])
    },
  }
}
