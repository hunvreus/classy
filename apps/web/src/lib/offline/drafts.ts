import { toast } from 'sonner'
import { reconcile } from '@classy/contracts/merge'
import { driveText, operation, type Receipt, type Snapshot } from '@classy/contracts/drive'
import { loadCollabSession } from '@/lib/collab/api'
import { recoverEdits } from '@/lib/collab/checkpoint'
import { fetchJson, HttpError } from '@/lib/http'
import { clearAttachments, resolveAttachments } from './attachments'
import { refreshMedia } from './cache'
import { assertCurrent, finish, read, store, writerLock, type Draft } from './journal'
import { accountId, draftKey } from './storage'

export type ReviewReason = 'read-only' | 'attachment' | 'size'
export type ReviewDraft = (current: string, local: string, reason?: ReviewReason) => Promise<string | null>

export async function replay(user: string, note: string, initialState: string, review?: ReviewDraft) {
  if (!read(user, note)) return
  const run = () => {
    const draft = read(user, note)
    if (!draft) return true
    const save = () => publish(user, note, initialState, draft, review)
    // A live Yjs writer may still deliver these edits with their original IDs.
    // Reapplying the same text over HTTP would create a second insertion.
    if (!draft.writer || !navigator.locks) return save()
    return navigator.locks.request(writerLock(draft.writer), { ifAvailable: true }, lock => lock ? save() : undefined)
  }
  return navigator.locks ? navigator.locks.request(draftKey(user, note), run) : run()
}

function merge(draft: Draft, local: string, current: string, initialState: string) {
  // A peer may already have deleted a confirmed local insertion.
  const recovered = draft.edits && local === draft.text
    ? recoverEdits(initialState, draft.edits, current) : null
  if (recovered && (recovered.text === current || recovered.text === local || current === draft.before)) return recovered.text
  const merged = reconcile(draft.before, current, local)
  // A textual diff includes edits already delivered and then undone by a
  // peer. Preserve their identities without bypassing overlap review.
  return merged !== null && recovered?.delivered ? recovered.text : merged
}

type Publication = Draft & { pending: NonNullable<Draft['pending']> }

async function prepare(
  user: string, note: string, draft: Draft, current: Snapshot, initialState: string, review?: ReviewDraft, tooLarge = false,
): Promise<Publication | null> {
  if (draft.pending) return { ...draft, pending: draft.pending }
  const local = await resolveAttachments(user, note, draft.text)
  assertCurrent(user, note, draft)
  const attachments = [...new Set([...(draft.attachments ?? []), ...local.ids])]
  const merged = merge(draft, local.text, current.text, initialState)
  const reason = local.missing ? 'attachment' : tooLarge ? 'size' : undefined
  const manual = !!reason || merged === null || (merged !== current.text && !driveText.safeParse(merged).success)
  let text = merged
  if (manual) {
    if (!review) throw new Error('Review required')
    const copy = merged ?? local.text
    text = reason ? await review(current.text, copy, reason) : await review(current.text, copy)
  }
  if (text == null) throw new Error('Draft retained')
  assertCurrent(user, note, draft)
  if (text === current.text) {
    await finish(user, note, { ...draft, attachments }, text)
    return null
  }
  // Save a manual merge before validation and publication, so even a failed
  // attempt keeps the submitted copy available to the user.
  if (manual) draft = store(user, note, { workspace: draft.workspace, before: current.text, text, attachments })
  const pending = {
    op: draft.op, base: current.rev, text, attachments,
    local: !manual && text !== local.text ? local.text : undefined,
  }
  operation.parse({ action: 'edit', op: pending.op, base: pending.base, text })
  const ready = { ...draft, attachments: undefined, pending }
  store(user, note, ready, draft.op)
  return ready
}

async function submit(user: string, note: string, draft: Publication) {
  const { op, base, text, attachments } = draft.pending
  // Only a definitive rejection releases the operation ID. A lost reply
  // must leave the immutable request intact for the next attempt.
  function rejected() {
    assertCurrent(user, note, draft)
    return store(user, note, { ...draft, attachments, pending: undefined })
  }

  assertCurrent(user, note, draft)
  const receipt = await fetchJson<Receipt>('/api/sync/files/' + note + '/operations', {
    method: 'POST',
    headers: { 'X-Classy-Account': user, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'edit', op, base, text }),
  }).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 413) return { rejected: rejected(), error }
    throw error
  })
  if ('rejected' in receipt) return receipt
  if (receipt.conflict) {
    rejected()
    throw new Error('Document changed during review')
  }
  return receipt
}

async function publish(user: string, note: string, initialState: string, draft: Draft, review?: ReviewDraft) {
  assertCurrent(user, note, draft)
  const head = () => fetchJson<Snapshot>('/api/sync/files/' + note + '/head', {
    headers: { 'X-Classy-Account': user }, cache: 'no-store',
  })
  let current = await head()
  let tooLarge = false

  // Finish a prior attempt first. Any later edits are relative to its local
  // copy, which excludes changes incorporated from other writers.
  while (true) {
    assertCurrent(user, note, draft)
    const ready = await prepare(user, note, draft, current, initialState, review, tooLarge)
    if (!ready) return true
    const result = await submit(user, note, ready)
    if ('rejected' in result) {
      if (!review || tooLarge) throw result.error
      tooLarge = true
      draft = result.rejected
      current = await head()
      continue
    }
    assertCurrent(user, note, ready)
    const { op, base, text, attachments, local } = ready.pending
    if (current.rev < result.rev && (result.rev > base + 1 || ready.op !== op)) {
      current = await head()
      assertCurrent(user, note, ready)
    }
    if (ready.op === op) {
      await finish(user, note, ready, current.rev >= result.rev ? current.text : text)
      return true
    }
    draft = store(user, note, { workspace: ready.workspace, before: local ?? text, text: ready.text })
    await clearAttachments(user, note, attachments, draft.text)
  }
}

// The open editor handles its own reconnect and conflict review. Other notes
// must also catch up after navigating away or restarting the browser.
export async function syncOtherDrafts() {
  const user = accountId()
  if (!user || !navigator.onLine) return
  const prefix = draftKey(user)
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith(prefix)) continue
    const note = name.slice(prefix.length)
    if (location.pathname.endsWith('/notes/' + note)) continue
    try {
      const draft = read(user, note)
      if (!draft?.workspace) continue
      const session = await loadCollabSession(note, user)
      if (session.offline || user !== accountId()) return
      if (session.locked || session.user.id !== user) throw new Error('No write access')
      if (await replay(user, note, session.initialState)) {
        void refreshMedia(user, { workspaceId: draft.workspace, id: note }).catch(() => undefined)
      }
    } catch {
      if (user === accountId() && navigator.onLine) {
        toast.warning('Some offline edits need attention. Open the affected note to review them.', { id: 'offline-review' })
      }
    }
  }
}
