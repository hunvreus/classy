import type { Snapshot } from '@classy/contracts/drive'
import { pendingEdits } from '@/lib/collab/checkpoint'
import { clearAttachments } from './attachments'
import { cached, remember } from './cache'
import { accountId, draftKey, noteTextPath } from './storage'

// The operation ID identifies a single immutable request, even when its reply
// was lost. A later keystroke starts a new draft without replacing that request.
type Submission = { op: string, base: number, text: string, local?: string, attachments: string[] }
export type Draft = {
  workspace: string
  before: string
  text: string
  op: string
  writer?: string
  edits?: string
  // A manual resolution replaces temporary markers before publication.
  // Keep the cleanup IDs even when a rejected submission needs a new op.
  attachments?: string[]
  pending?: Submission
}

export function read(user: string, note: string): Draft | null {
  if (accountId() !== user) return null
  return JSON.parse(localStorage.getItem(draftKey(user, note)) ?? 'null')
}

export async function offlineText(user: string, note: string) {
  const copy: unknown = await cached(noteTextPath(note)).catch(() => null)
  if (accountId() !== user) return null
  return read(user, note)?.text ?? (typeof copy === 'string' ? copy : null)
}

function isCurrent(user: string, note: string, draft: Draft) {
  const current = read(user, note)
  return current?.op === draft.op && current.pending?.op === draft.pending?.op
}

export function assertCurrent(user: string, note: string, draft: Draft) {
  if (!isCurrent(user, note, draft)) throw new Error('Newer draft retained')
}

export function store(user: string, note: string, data: Omit<Draft, 'op'>, op: string = crypto.randomUUID()) {
  if (accountId() !== user) throw new Error('Account changed')
  const draft = { ...data, op }
  localStorage.setItem(draftKey(user, note), JSON.stringify(draft))
  return draft
}

function storeUpdate(user: string, note: string, data: Omit<Draft, 'op' | 'edits'>, edits?: string) {
  if (edits) {
    try {
      return store(user, note, { ...data, edits })
    } catch {
      // Under storage pressure keep the full text even if Yjs deltas do not fit.
    }
  }
  return store(user, note, data)
}

// Each live binding only owns its own edits. A passive tab showing the same
// note must not block recovery after the original writer closes or crashes.
export const writerLock = (id: string) => 'classy-writer-' + id

function holdWriter(signal?: AbortSignal) {
  if (!signal || signal.aborted || !navigator.locks) return
  const id = crypto.randomUUID()
  void navigator.locks.request(writerLock(id), () => new Promise<void>(resolve => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })).catch(() => undefined)
  return id
}

export type JournalFailure = 'account' | 'other-tab' | 'storage'

// A live tab can advance its own pending copy when peers edit the note. A
// passive tab must never replace the draft belonging to a disconnected editor.
export function createJournal(user: string, note: string, workspace: string, initial: string, signal?: AbortSignal) {
  const writer = holdWriter(signal)
  let previous = initial
  let gap = false
  let lastOp: string | undefined
  const cache = (text: string) => void remember(noteTextPath(note), text, user).catch(() => undefined)
  cache(initial)
  function record(text: string, update?: Uint8Array | 'snapshot'): 'saved' | 'skipped' | JournalFailure {
    // A missing update (especially a delete) can make a valid later Yjs
    // delta incomplete. Fall back to the full text until it is acknowledged.
    if (gap && !update) return 'skipped'
    const complete = !gap
    if (update) gap = true
    try {
      if (accountId() !== user) return update ? 'account' : 'skipped'
      const prior = read(user, note)
      const owned = prior && prior.op === lastOp
      if (update && prior && !owned && (update === 'snapshot' || (prior.text !== previous && prior.text !== text))) {
        return 'other-tab'
      }
      if (!update && !owned) {
        cache(text)
      } else {
        const canAppend = complete && (!prior || (owned && prior.edits))
        const edits = !update ? prior?.edits : canAppend && update !== 'snapshot' ? pendingEdits(update, prior?.edits) : undefined
        lastOp = storeUpdate(user, note, {
          workspace, writer, before: prior?.before ?? previous, text,
          pending: prior?.pending, attachments: prior?.attachments,
        }, edits).op
      }
      previous = text
      gap = false
      return 'saved'
    } catch {
      return 'storage'
    }
  }

  function ownsDraft() {
    try {
      const draft = read(user, note)
      return !draft || Boolean(writer && draft.writer === writer && draft.op === lastOp &&
        !draft.pending && !draft.attachments?.length && !draft.text.includes('<!-- classy-upload:'))
    } catch {
      return false
    }
  }
  return Object.assign(record, { ownsDraft })
}

export async function finish(user: string, note: string, draft: Draft, text: string) {
  assertCurrent(user, note, draft)
  await remember(noteTextPath(note), text, user).catch(() => undefined)
  assertCurrent(user, note, draft)
  localStorage.removeItem(draftKey(user, note))
  await clearAttachments(user, note, draft.pending?.attachments ?? draft.attachments ?? [])
}

// A live document can have unacknowledged local changes when the socket closes.
export async function acknowledge(user: string, note: string) {
  const draft = read(user, note)
  if (!draft || draft.pending) return
  const endpoint = '/api/sync/files/' + note + '/head'
  const response = await fetch(endpoint, { cache: 'no-store', headers: { 'X-Classy-Account': user } })
  if (response.status === 503 && isCurrent(user, note, draft)) return 'busy'
  if (!response.ok) return
  const head = await response.json() as Snapshot
  if (isCurrent(user, note, draft) && head.text === draft.text) {
    await finish(user, note, draft, draft.text)
  }
}
