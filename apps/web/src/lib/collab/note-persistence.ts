import type * as Y from 'yjs'
import type { NoteImages } from '@/lib/offline/images'
import { cacheOpenedNote, refreshMedia } from '@/lib/offline/cache'
import { acknowledge, createJournal, type JournalFailure } from '@/lib/offline/journal'
import { protectPendingWork } from '@/lib/pending-work'
import type { Note } from '@/lib/workspace/types'
import type { CollabSession } from './api'

export function cacheSession(note: Note, session: CollabSession, userId: string, signal: AbortSignal, full: () => void,
  images: NoteImages, text?: string) {
  if (session.offline) return
  void cacheOpenedNote(note, session, userId, images, text).catch(error => {
    if (!signal.aborted && error instanceof DOMException && error.name === 'QuotaExceededError') full()
  })
}

export type NoteChange = (text: string, source: 'local' | 'remote') => void

// Local durability follows the document. Only server checks follow the socket.
export function observeNote(doc: Y.Doc, note: Note, userId: string, signal: AbortSignal,
  change: NoteChange, report: (problem: JournalFailure | null) => void) {
  const text = doc.getText('content')
  const journal = createJournal(userId, note.id, note.workspaceId, text.toString(), signal)
  let release: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let online = false
  let dirty = false

  function schedule(retry = false) {
    clearTimeout(timer)
    if (!online || !dirty) return
    timer = setTimeout(() => {
      dirty = false
      void acknowledge(userId, note.id).then(status => {
        if (status !== 'busy' || retry || dirty || signal.aborted) return
        dirty = true
        schedule(true)
      }).catch(() => undefined)
      if (!retry) void refreshMedia(userId, note, true).catch(() => undefined)
    }, 1800)
  }

  function update(bytes: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) {
    const content = doc.share.get('content')
    if (!content || !transaction.changed.has(content)) return
    const value = text.toString()
    const result = journal(value, transaction.local ? bytes : undefined)
    if (result !== 'skipped') report(result === 'saved' ? null : result)
    if (transaction.local) {
      if (result === 'saved') {
        release?.()
        release = undefined
      } else {
        release ??= protectPendingWork('note')
      }
    }
    dirty = true
    schedule()
    change(value, transaction.local ? 'local' : 'remote')
  }

  doc.on('update', update)
  signal.addEventListener('abort', () => {
    doc.off('update', update)
    clearTimeout(timer)
    release?.()
  }, { once: true })
  return {
    pending: () => !!release,
    retry() {
      // The failed delta may be missing from the journal. Preserve the complete
      // text before letting a new permission check replace the read-only view.
      if (!release || signal.aborted || journal(text.toString(), 'snapshot') !== 'saved') return false
      release()
      release = undefined
      return true
    },
    ownsDraft: journal.ownsDraft,
    connected(value: boolean) {
      online = value
      schedule()
    },
  }
}
