import { patchText } from '@classy/contracts/merge'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import type { CollabSession } from '@/lib/collab/api'
import { base64ToBytes } from '@/lib/collab/checkpoint'
import { watchConnection, type AccessChange } from '@/lib/collab/connection'
import { cacheSession, type NoteChange } from '@/lib/collab/note-persistence'
import { recoverNote, waitForServer } from '@/lib/collab/note-recovery'
import { createWriter, keepWriter, type WriterScope, type Writer } from '@/lib/collab/writer'
import { colorForUser } from '@/lib/collab/palette'
import { toCollabAwarenessUser } from '@/lib/collab/presence'
import type { NoteImages } from '@/lib/offline/images'
import type { JournalFailure } from '@/lib/offline/journal'
import type { ReviewDraft } from '@/lib/offline/drafts'
import { isOptimisticNoteId } from '@/lib/workspace/optimistic'
import type { Note } from '@/lib/workspace/types'
import { readRemotePresenceUsers, type PresenceUser } from './collab-utils'

type Binding =
  | { mode: 'snapshot' | 'locked'; content: string; ydoc: Y.Doc | null }
  | { mode: 'live'; content: string; ydoc: Y.Doc; provider: WebsocketProvider }

type Options = {
  scope: WriterScope | null
  images: NoteImages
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
    unsaved: (copy: () => string | undefined, retry: () => boolean) => void
    readOnly: (review: () => void) => void
  }
  status: (issue: 'none' | 'offline' | 'service') => void
  presence: (users: PresenceUser[]) => void
  change: NoteChange
  refreshLock: () => void
  reconnect: () => void
  lock: (reason: AccessChange | 'unsaved') => void
  offline: () => void
}

// Every visible binding needs fresh permission, even if its original writer is still live.
export function connectNote(note: Note, options: Options) {
  const { userId, notices, status } = options
  const controller = new AbortController()
  const { signal } = controller
  const review = options.review(signal)
  let doc: Y.Doc | undefined
  let writer: Writer | undefined
  let stopPresence: (() => void) | undefined
  let stopConnection: (() => void) | undefined
  let stopRecovery: (() => void) | undefined
  let preview: number | undefined
  let locked = false
  const pending = () => writer?.journal.pending() ?? false

  function bind(state: Binding) {
    if (preview !== undefined) cancelAnimationFrame(preview)
    options.bind(state)
  }

  function disconnect() {
    stopConnection?.()
    stopConnection = undefined
    stopPresence?.()
    writer?.journal.connected(false)
    writer?.provider.disconnect()
    options.presence([])
  }

  function lock(reason: AccessChange, reopen = options.reconnect) {
    if (signal.aborted || locked) return
    locked = true
    stopRecovery?.()
    disconnect()
    // Replacing the view here would destroy the only copy of the edit.
    if (writer && pending()) {
      options.lock('unsaved')
      return notices.unsaved(
        () => signal.aborted ? undefined : writer?.doc.getText('content').toString(),
        () => {
          if (signal.aborted || !writer?.journal.retry()) return false
          options.refreshLock()
          return true
        },
      )
    }
    options.lock(reason)
    if (reason === 'access') reopen()
  }

  function suspend() {
    if (locked || signal.aborted || stopRecovery) return
    disconnect()
    options.offline()
    status('offline')
    stopRecovery = waitForServer(userId, pending, options.reconnect)
  }

  function start(live: Writer, session: Extract<CollabSession, { locked: false }>) {
    writer = live
    const { provider, doc, journal } = live
    live.listen({ change: options.change, report: notices.journal })
    const { awareness } = provider
    awareness.setLocalState({ user: toCollabAwarenessUser(session.user, colorForUser(userId)) })
    const update = () => options.presence(readRemotePresenceUsers(provider, userId))
    awareness.on('change', update)
    stopPresence = () => awareness.off('change', update)
    update()
    bind({ mode: 'live', content: doc.getText('content').toString(), ydoc: doc, provider })
    if (session.offline || !navigator.onLine) return suspend()
    stopConnection = watchConnection(provider, {
      noteId: note.id, userId, expiresAt: session.expiresAt, lock,
      status(issue) {
        journal.connected(issue === 'none')
        status(issue)
      },
    })
    if (!provider.shouldConnect) provider.connect()
  }

  async function initialize() {
    const source = await recoverNote({ scope: options.scope, note, userId, signal, review, recheck: options.recheck, openSession: options.openSession })
    if (signal.aborted || locked) {
      if (source.kind === 'resumed') source.writer.destroy()
      return
    }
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
    if (source.kind === 'resumed') {
      const content = source.writer.doc.getText('content').toString()
      cacheSession(note, source.session, userId, signal, notices.storageFull, options.images, content)
      if (content !== note.content) options.change(content, 'remote')
      return start(source.writer, source.session)
    }
    const { session, copy } = source
    cacheSession(note, session, userId, signal, notices.storageFull, options.images)
    doc = new Y.Doc()
    const initial = base64ToBytes(session.initialState)
    if (initial.length) Y.applyUpdate(doc, initial)
    const text = doc.getText('content')
    if (session.locked) {
      const content = text.toString()
      bind({ mode: 'locked', content, ydoc: doc })
      if (copy !== null && copy !== content) notices.readOnly(() => { void review(content, copy, 'read-only') })
      if (session.offline || !navigator.onLine) suspend()
      return
    }
    if (copy !== null) patchText(text, copy)
    start(createWriter(note, session, doc), session)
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
    checkAccess(locked: boolean, canEditContent: boolean) {
      if (note.locked !== locked || note.permissions.canEditContent !== canEditContent) lock('access', options.refreshLock)
    },
    dispose() {
      if (preview !== undefined) cancelAnimationFrame(preview)
      stopRecovery?.()
      stopConnection?.()
      stopPresence?.()
      controller.abort()
      if (!writer) doc?.destroy()
      else if (locked || stopRecovery || !keepWriter(options.scope, writer)) writer.destroy()
      status('none')
      options.presence([])
    },
  }
}
