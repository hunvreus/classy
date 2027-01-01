// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { acknowledge, createJournal, offlineText } from '@/lib/offline/journal'
import { replay, type ReviewDraft } from '@/lib/offline/drafts'

const draftKey = 'classy-draft-user:note'
const ownerKey = 'classy-offline-account'
const send = vi.fn()
let head: string
beforeEach(() => {
  head = 'A'
  localStorage.setItem(ownerKey, 'user')
  vi.stubGlobal('fetch', send)
  send.mockImplementation(async (url: string) => Response.json(url.endsWith('/head') ? { text: head, rev: 2 } : { rev: 3 }))
})
afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  send.mockReset()
  document.body.replaceChildren()
})

function setup(value = 'A', signal?: AbortSignal) {
  const client = new Y.Doc()
  const server = new Y.Doc()
  const text = client.getText('content')
  const remote = server.getText('content')
  const push = () => Y.applyUpdate(server, Y.encodeStateAsUpdate(client))
  const pull = () => Y.applyUpdate(client, Y.encodeStateAsUpdate(server))
  const recover = (review?: ReviewDraft) => replay('user', 'note', Buffer.from(Y.encodeStateAsUpdate(server)).toString('base64url'), review)
  remote.insert(0, value)
  pull()
  const record = createJournal('user', 'note', 'workspace', value, signal)
  client.on('update', (update, _, _doc, tx) => record(text.toString(), tx.local ? update : undefined))
  return { text, remote, push, pull, recover, record }
}
function publications() {
  return send.mock.calls.filter(([url]) => url.endsWith('/operations')).map(([, options]) => JSON.parse(options.body).text)
}

it.each([true, false])('does not replay an insertion a collaborator removed (received deletion: %s)', async received => {
  const { text, remote, push, pull, recover } = setup()
  text.insert(1, 'B')
  push()
  remote.delete(1, 1)
  if (received) {
    pull()
    expect(await offlineText('user', 'note')).toBe('A')
  }
  await recover()
  expect(publications()).toEqual([])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('keeps a deletion until its delete set reaches the server, even if its insert was accepted', async () => {
  const { text, push, recover } = setup()
  text.insert(1, 'B')
  push()
  text.delete(1, 1)
  head = 'AB'
  expect(await offlineText('user', 'note')).toBe('A')
  await recover()
  expect(publications()).toEqual(['A'])
})

it('does not repeat a confirmed delete after a collaborator restores the original text', async () => {
  const { text, remote, push, recover } = setup()
  text.delete(0, 1)
  push()
  remote.insert(0, 'A')
  await recover()
  expect(publications()).toEqual([])
})

it('retains offline edits on network failure, then merges unrelated remote changes', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockRejectedValueOnce(new Error('connection lost'))
  await expect(recover()).rejects.toThrow()
  expect(await offlineText('user', 'note')).toBe('AB')
  head = 'CA'
  await recover()
  expect(publications()).toEqual(['CAB'])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('does not let a passive tab replace a pending offline draft', async () => {
  const { remote, pull } = setup()
  setup().text.insert(1, 'B')
  remote.insert(1, 'C')
  pull()
  expect(await offlineText('user', 'note')).toBe('AB')
})

it('cannot acknowledge a newer draft while the request is in flight', async () => {
  const { text } = setup()
  text.insert(1, 'B')
  head = 'AB'
  const pending = acknowledge('user', 'note')
  text.insert(2, 'C')
  await pending
  expect(await offlineText('user', 'note')).toBe('ABC')
})

it('keeps the reviewed merge if publishing races with another change', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  head = 'AC'
  send.mockResolvedValueOnce(Response.json({ text: head, rev: 2 }))
    .mockResolvedValueOnce(Response.json({ conflict: 'race', rev: 3 }))
  const review = vi.fn(async () => 'Manual resolution')
  await expect(recover(review)).rejects.toThrow('Document changed during review')
  expect(review).toHaveBeenCalledWith('AC', 'AB')
  expect(await offlineText('user', 'note')).toBe('Manual resolution')
  await recover()
  expect(publications()).toEqual(['Manual resolution', 'Manual resolution'])
})

it('stops opening a stale copy when another tab edits while fetching the head', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  const pending = recover()
  text.insert(2, 'C')
  await expect(pending).rejects.toThrow('Newer draft retained')
  expect(await offlineText('user', 'note')).toBe('ABC')
  expect(publications()).toEqual([])
})

it('prevents a new tab from replacing a different pending copy', async () => {
  const first = setup()
  const second = setup()
  first.text.insert(1, 'B')
  second.text.insert(1, 'C')
  expect(await offlineText('user', 'note')).toBe('AB')
  first.text.insert(2, 'D')
  expect(await offlineText('user', 'note')).toBe('ABD')
})

it('allows editing a retained copy that was actually opened', async () => {
  setup().text.insert(1, 'B')
  setup('AB').text.insert(2, 'C')
  expect(await offlineText('user', 'note')).toBe('ABC')
})

it('reuses the exact publication after a lost response, even if another writer reverted it', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockRejectedValueOnce(new TypeError('Lost response after commit'))
  await expect(recover()).rejects.toThrow()
  const submitted = send.mock.calls.find(([url]) => url.endsWith('/operations'))![1].body
  // The server accepted AB at rev 3 and another writer returned to A at rev 4.
  send.mockImplementation(async (url: string) => Response.json(url.endsWith('/head')
    ? { text: 'A', rev: 4 } : { rev: 3 }))
  await recover()
  const requests = send.mock.calls.filter(([url]) => url.endsWith('/operations'))
  expect(requests.map(([, request]) => request.body)).toEqual([submitted, submitted])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('keeps later edits separate from a publication waiting for its receipt', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockRejectedValueOnce(new TypeError('Lost reply'))
  await expect(recover()).rejects.toThrow()
  text.insert(2, 'C')
  head = 'XAB'
  send.mockImplementation(async (url: string) => Response.json(url.endsWith('/head')
    ? { text: head, rev: 4 } : { rev: 3 }))
  await recover()
  expect(publications()).toEqual(['AB', 'AB', 'XABC'])
  const requests = send.mock.calls.filter(([url]) => url.endsWith('/operations'))
    .map(([, options]) => JSON.parse(options.body))
  expect(requests[1]).toEqual(requests[0])
  expect(requests[2].op).not.toEqual(requests[0].op)
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('does not clear a changed draft after a pending offline upload finishes', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockImplementationOnce(async () => {
      text.insert(2, 'C')
      return Response.json({ rev: 3 })
    })
  await expect(recover()).rejects.toThrow('Newer draft retained')
  expect(await offlineText('user', 'note')).toBe('ABC')
  head = 'AB'
  await recover()
  expect(publications()).toEqual(['AB', 'AB', 'ABC'])
})

it('replays newer edits against the original local copy, excluding the last remote merge', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  head = 'XA'
  send.mockResolvedValueOnce(Response.json({ text: head, rev: 2 }))
    .mockRejectedValueOnce(new TypeError('Lost reply'))
  await expect(recover()).rejects.toThrow()
  text.insert(2, 'C')
  head = 'XAB'
  send.mockImplementation(async (url: string) => Response.json(url.endsWith('/head')
    ? { text: head, rev: 3 } : { rev: 3 }))
  await recover()
  expect(publications()).toEqual(['XAB', 'XAB', 'XABC'])
})

it('keeps the draft when a conflict is deferred, including in the background', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  head = 'AC'
  await expect(recover()).rejects.toThrow('Review required')
  await expect(recover(async () => null)).rejects.toThrow('Draft retained')
  expect(await offlineText('user', 'note')).toBe('AB')
  expect(publications()).toEqual([])
  await recover(async current => current)
  expect(localStorage.getItem(draftKey)).toBeNull()
  expect(publications()).toEqual([])
})

it('does not send a review result after another tab edits the offline copy', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  head = 'AC'
  await expect(recover(async () => {
    text.insert(2, 'D')
    return 'My merge'
  })).rejects.toThrow('Newer draft retained')
  expect(await offlineText('user', 'note')).toBe('ABD')
  expect(publications()).toEqual([])
})

it('keeps the original account draft when switching identity during review', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  head = 'AC'
  await expect(recover(async () => {
    localStorage.setItem(ownerKey, 'other')
    return 'My merge'
  })).rejects.toThrow()
  expect(await offlineText('user', 'note')).toBeNull()
  expect(publications()).toEqual([])
  localStorage.setItem(ownerKey, 'user')
  expect(await offlineText('user', 'note')).toBe('AB')
})

it('does not issue a new operation when a response is lost after a manual merge', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockResolvedValueOnce(Response.json({ text: 'AC', rev: 2 }))
    .mockRejectedValueOnce(new TypeError('Lost reply'))
  await expect(recover(async () => 'Both')).rejects.toThrow()
  expect(await offlineText('user', 'note')).toBe('Both')
  head = 'Edited again'
  await recover()
  const requests = send.mock.calls.filter(([url]) => url.endsWith('/operations'))
  expect(requests[1][1].body).toEqual(requests[0][1].body)
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('does not let an older live acknowledgment clear a pending publication', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  let finish!: (reply: Response) => void
  send.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
  const live = acknowledge('user', 'note')
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockRejectedValueOnce(new TypeError('Reply lost'))
  await expect(recover()).rejects.toThrow()
  finish(Response.json({ text: 'AB', rev: 2 }))
  await live
  expect(await offlineText('user', 'note')).toBe('AB')
})

it('offers a manual review when an offline draft exceeds the sync limit', async () => {
  const { text, recover } = setup()
  text.insert(1, 'v'.repeat(128_000))
  const review = vi.fn(async () => 'shortened')
  await recover(review)
  expect(review).toHaveBeenCalledWith('A', text.toString())
  expect(publications()).toEqual(['shortened'])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('lets the user keep the current document if a merged draft is too large', async () => {
  const { text, recover } = setup()
  text.insert(1, 'v'.repeat(80_000))
  head = 'X'.repeat(80_000) + 'A'
  await recover(async current => current)
  expect(publications()).toEqual([])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('does not report a failed save when a confirmed attachment cannot be evicted', async () => {
  const { recover } = setup()
  const op = crypto.randomUUID()
  localStorage.setItem(draftKey, JSON.stringify({
    workspace: 'workspace', before: 'A', text: 'AB', op,
    pending: { op, base: 2, text: 'AB', attachments: ['upload'] },
  }))
  vi.stubGlobal('caches', { open: async () => ({ delete: () => Promise.reject(new Error('Unavailable')) }) })
  await expect(recover()).resolves.toBe(true)
  expect(publications()).toEqual(['AB'])
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('offers recovery without publishing missing attachment markers or losing a dismissed draft', async () => {
  const { text, recover } = setup()
  const marker = '<!-- classy-upload:00000000-0000-0000-0000-000000000000 -->'
  const remove = vi.fn()
  vi.stubGlobal('caches', { open: async () => ({ match: async () => undefined, delete: remove }) })
  text.insert(1, ' caption ' + marker)
  const original = localStorage.getItem(draftKey)
  const review = vi.fn<ReviewDraft>().mockResolvedValueOnce(null).mockResolvedValueOnce('Saved caption')
  await expect(recover()).rejects.toThrow()
  await expect(recover(review)).rejects.toThrow('Draft retained')
  expect(review).toHaveBeenCalledWith('A', 'A caption [Missing attachment]', 'attachment')
  expect(localStorage.getItem(draftKey)).toBe(original)
  expect(publications()).toEqual([])
  expect(remove).not.toHaveBeenCalled()
  await expect(recover(review)).resolves.toBe(true)
  expect(publications()).toEqual(['Saved caption'])
  expect(localStorage.getItem(draftKey)).toBeNull()
  expect(remove).toHaveBeenCalledOnce()
})

it('offers revision after a server size rejection without looping on another rejection', async () => {
  const { text, recover } = setup()
  text.insert(1, 'very long')
  send.mockImplementation(async (url: string) => url.endsWith('/head')
    ? Response.json({ text: 'A', rev: 2 })
    : Response.json({ error: 'Too large' }, { status: 413 }))
  const review = vi.fn<ReviewDraft>().mockResolvedValue('Shorter')
  await expect(recover(review)).rejects.toThrow()
  expect(review).toHaveBeenCalledExactlyOnceWith('A', 'Avery long', 'size')
  expect(publications()).toEqual(['Avery long', 'Shorter'])
  const ops = send.mock.calls.filter(([url]) => url.endsWith('/operations')).map(([, options]) => JSON.parse(options.body).op)
  expect(ops[0]).not.toBe(ops[1])
  expect(await offlineText('user', 'note')).toBe('Shorter')
})

it('rebases a rejected oversized merge without repeating the rejected operation forever', async () => {
  const { text, recover } = setup()
  text.insert(1, 'B')
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockResolvedValueOnce(Response.json({ error: 'Document too large' }, { status: 413 }))
  await expect(recover()).rejects.toThrow()
  expect(await offlineText('user', 'note')).toBe('AB')
  head = 'AC'
  await recover(async () => 'Reviewed')
  expect(publications()).toEqual(['AB', 'Reviewed'])
})

it('reports an account mismatch only for local edits', () => {
  const record = createJournal('user', 'note', 'workspace', 'original')
  localStorage.removeItem(ownerKey)
  expect(record('remote')).toBe('skipped')
  expect(record('new text', new Uint8Array())).toBe('account')
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('allows only the writer owning the unchanged draft to resume delivery', () => {
  const tab = new AbortController()
  vi.stubGlobal('navigator', { locks: { request: async () => {} } })
  const { text, record } = setup('A', tab.signal)
  text.insert(1, 'B')
  const saved = JSON.parse(localStorage.getItem(draftKey)!)
  expect(record.ownsDraft()).toBe(true)
  for (const change of [
    { writer: 'another' }, { op: 'another' }, { pending: { op: 'published' } },
    { attachments: ['local'] }, { text: '<!-- classy-upload:pending -->' },
  ]) {
    localStorage.setItem(draftKey, JSON.stringify({ ...saved, ...change }))
    expect(record.ownsDraft()).toBe(false)
  }
  tab.abort()
})

it('does not replay a live writer’s updates as a second Markdown edit in another tab', async () => {
  const busy = new Set<string>()
  // Simulate a shared origin with one tab still owning its Yjs connection.
  const request = async (name: string, options: unknown, action?: (lock: unknown) => unknown) => {
    const run = action ?? options as (lock: unknown) => unknown
    if (busy.has(name)) return run(null)
    busy.add(name)
    try { return await run({ name }) } finally { busy.delete(name) }
  }
  vi.stubGlobal('navigator', { onLine: true, locks: { request } })
  const tab = new AbortController()
  const { text, recover } = setup('A', tab.signal)
  text.insert(1, 'B')
  try {
    await recover()
    expect(send).not.toHaveBeenCalled()
    expect(await offlineText('user', 'note')).toBe('AB')
  } finally {
    tab.abort()
  }
  await vi.waitFor(() => expect(busy.size).toBe(0))
  expect(await recover()).toBe(true)
  expect(publications()).toEqual(['AB'])
})

it('keeps a peer deletion when only the first of two insertions reached the server', async () => {
  const { text, remote, push, recover } = setup('Line 1\nLine 2')
  text.insert(text.length, '\nLine 3')
  push()
  text.insert(text.length, '\nLine 4')
  remote.delete('Line 1\nLine 2'.length, '\nLine 3'.length)
  remote.insert('Line 1'.length, ' edited')
  head = remote.toString()
  await recover()
  expect(publications()).toEqual(['Line 1 edited\nLine 2\nLine 4'])
})

it('keeps a peer restoration when only the delete from a longer draft was delivered', async () => {
  const { text, remote, push, recover } = setup('First\nSecond\nThird\nLast')
  text.delete('First\nSecond\n'.length, 'Third\n'.length)
  push()
  text.insert(text.length, ' line')
  remote.insert('First\nSecond\n'.length, 'Third\n')
  remote.insert(0, 'New ')
  head = remote.toString()
  await recover()
  expect(publications()).toEqual(['New First\nSecond\nThird\nLast line'])
})

it('still asks before publishing two overlapping offline rewrites', async () => {
  const { text, remote, recover } = setup('A')
  text.insert(1, 'L')
  remote.insert(1, 'R')
  head = remote.toString()
  const review = vi.fn(async () => 'ARL')
  await recover(review)
  expect(review).toHaveBeenCalledWith('AR', 'AL')
  expect(publications()).toEqual(['ARL'])
})

it.each(['conflict', 'oversize'])('clears resolved attachments after retrying a rejected draft (%s)', async reason => {
  const { recover } = setup()
  const op = crypto.randomUUID()
  localStorage.setItem(draftKey, JSON.stringify({
    workspace: 'workspace', before: 'A', text: '![Photo](photo.png)', op,
    pending: { op, base: 2, text: '![Photo](photo.png)', attachments: ['photo'] },
  }))
  const remove = vi.fn(async () => true)
  vi.stubGlobal('caches', { open: async () => ({ delete: remove }) })
  send.mockResolvedValueOnce(Response.json({ text: 'A', rev: 2 }))
    .mockResolvedValueOnce(reason === 'conflict' ? Response.json({ conflict: 'race', rev: 3 }) :
      Response.json({ message: 'Too large' }, { status: 413 }))
  await expect(recover()).rejects.toThrow()
  expect(remove).not.toHaveBeenCalled()
  await recover()
  expect(remove).toHaveBeenCalledWith('/offline/attachments/note/photo')
})

it('does not drop a deletion after the journal failed to store the first edit', async () => {
  head = 'AB'
  const { text, recover } = setup(head)
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota') })
  text.delete(0, 1)
  storage.mockRestore()
  text.insert(1, 'C')
  expect(await offlineText('user', 'note')).toBe('BC')
  await recover()
  expect(publications()).toEqual(['BC'])
})

it('never replaces a different writer or account on manual storage retry', () => {
  const record = createJournal('user', 'note', 'workspace', 'A')
  const prior = JSON.stringify({ text: 'A', op: 'other-writer', workspace: 'workspace' })
  localStorage.setItem(draftKey, prior)
  expect(record('B', 'snapshot')).toBe('other-tab')
  localStorage.setItem(ownerKey, 'different')
  expect(record('B', 'snapshot')).toBe('account')
  expect(localStorage.getItem(draftKey)).toBe(prior)
})
