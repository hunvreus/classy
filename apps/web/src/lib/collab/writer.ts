import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import type { JournalFailure } from '@/lib/offline/journal'
import { accountCleared, accountId, accountKey } from '@/lib/offline/storage'
import type { Note } from '@/lib/workspace/types'
import type { CollabSession } from './api'
import { base64ToBytes } from './checkpoint'
import { observeNote, type NoteChange } from './note-persistence'

type Session = Extract<CollabSession, { locked: false }>
export type Writer = ReturnType<typeof createWriter>

// The writer lock and journal live as long as the transport, independently
// of the editor that currently displays the document.
export function createWriter(note: Note, session: Session, doc: Y.Doc) {
  const lifetime = new AbortController()
  const userId = session.user.id
  const provider = new WebsocketProvider(session.endpoint, session.room, doc, {
    connect: false, disableBc: true, params: { token: session.token },
  })
  let listener: { change: NoteChange; report: (problem: JournalFailure | null) => void } | undefined
  const journal = observeNote(doc, note, userId, lifetime.signal,
    (text, source) => listener?.change(text, source), problem => listener?.report(problem))
  return {
    doc, provider, journal, userId, noteId: note.id, workspaceId: note.workspaceId,
    endpoint: session.endpoint, room: session.room,
    listen(next?: typeof listener) { listener = next },
    destroy() {
      listener = undefined
      provider.awareness.setLocalState(null)
      provider.destroy()
      lifetime.abort()
      doc.destroy()
    },
  }
}

// Keep the previous note only during a short sidebar round trip. While the
// next session is checked, both the departing and returning writer can exist.
export type WriterScope = {
  active: boolean
  entries: Map<string, { writer: Writer; release: () => void; close: () => void; expires: number }>
}
const grace = 8_000

function usable(writer: Writer) {
  const { provider, journal } = writer
  return navigator.onLine && accountId() === writer.userId && provider.shouldConnect &&
    (provider.wsconnecting || provider.wsconnected) && !journal.pending() && journal.ownsDraft()
}

export function keepWriter(scope: WriterScope | null, writer: Writer) {
  if (!scope?.active || !usable(writer)) return false
  const { noteId, provider } = writer
  const { entries } = scope
  entries.get(noteId)?.close()
  if (entries.size >= 2) entries.values().next().value?.close()
  writer.listen()
  provider.awareness.setLocalState(null)
  function close() {
    const current = entries.get(noteId)
    if (current?.writer !== writer) return
    current.release()
    writer.destroy()
  }
  const timer = window.setTimeout(close, grace)
  const controller = new AbortController()
  const { signal } = controller
  window.addEventListener(accountCleared, close, { signal })
  window.addEventListener('offline', close, { signal })
  window.addEventListener('pagehide', close, { signal })
  window.addEventListener('storage', event => {
    if (event.key === accountKey || !event.key) close()
  }, { signal })
  const connected = () => writer.journal.connected(provider.wsconnected)
  provider.on('status', connected)
  provider.on('connection-close', close)
  provider.on('connection-error', close)
  entries.set(noteId, {
    writer, close, expires: Date.now() + grace,
    release() {
      entries.delete(noteId)
      window.clearTimeout(timer)
      controller.abort()
      provider.off('status', connected)
      provider.off('connection-close', close)
      provider.off('connection-error', close)
    },
  })
  return true
}

// Text equality cannot establish Yjs identity. If a checkpoint advanced
// past the socket or was replaced, let normal recovery reconcile the draft.
function includesCheckpoint(doc: Y.Doc, initialState: string) {
  try {
    return Y.snapshotContainsUpdate(Y.snapshot(doc), base64ToBytes(initialState))
  } catch {
    return false
  }
}

export function takeWriter(scope: WriterScope | null, note: Note, userId: string, session?: CollabSession) {
  const entry = scope?.entries.get(note.id)
  if (!entry) return
  entry.release()
  const { writer } = entry
  if (session && !session.locked && !session.offline && session.user.id === userId && userId === writer.userId &&
      note.workspaceId === writer.workspaceId && session.endpoint === writer.endpoint && session.room === writer.room &&
      entry.expires > Date.now() && usable(writer) && includesCheckpoint(writer.doc, session.initialState)) {
    writer.provider.params = { ...writer.provider.params, token: session.token }
    return writer
  }
  writer.destroy()
}
