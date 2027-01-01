// @vitest-environment jsdom
import '../fixtures/editor'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef, type ComponentProps } from 'react'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { prepareCollabSession } from '@/lib/collab/api'
import { pendingEdits } from '@/lib/collab/checkpoint'
import { queryKeys } from '@/lib/query'
import { draft } from '@/lib/editor/property-session'
import { encodeYjsRelativePosition } from '@/lib/editor/yjs-anchors'
import { RecentWriters } from '@/features/workspace/editor/writer-scope'
import type { WriterScope } from '@/lib/collab/writer'
import { clearOffline } from '@/lib/offline/cache'
import { WorkspaceEditor } from '@/features/workspace/editor'
import { defaultEditorPreferences as preferences } from '@/lib/user/config'
import { toast } from 'sonner'
import { store } from '@/lib/offline/journal'
import { pending } from '../pending'

const user = { id: 'author', name: 'Editor', image: null, handle: null, email: null, kind: 'user' as const }
const writable = {
  user, initialContent: '', initialState: '', locked: false, token: 'token', room: 'note',
  endpoint: 'ws://test.invalid', expiresAt: '2030-01-01T00:00:00Z',
}
const send = vi.fn<typeof fetch>()
const connect = vi.spyOn(WebsocketProvider.prototype, 'connect')
beforeEach(() => {
  localStorage.setItem('classy-offline-account', 'author')
  vi.useFakeTimers({ now: new Date('2029-12-31T23:59:00Z') })
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  connect.mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function setup(locked = false, client = new QueryClient(), scope: WriterScope | null = null, canEditContent = true) {
  const view = createRef<EditorView>()
  const props: ComponentProps<typeof WorkspaceEditor> = {
    view, user, preferences, previews: preferences.previews, linkFormat: { path: 'shortest', syntax: 'markdown' },
    note: {
      id: 'note', workspaceId: 'space', name: 'Note', content: 'preview', locked, favorite: false,
      deletedAt: null, deletedBy: null, parentFolderId: null, updatedAt: '', createdAt: '',
      permissions: {
        canFavorite: true, canComment: true, canEditContent, canRename: true, canCreateChildren: false,
        canDuplicate: true, canMove: true, canDelete: true, canShare: true, canLock: true,
      },
    },
    editable: canEditContent && !locked, commentable: true, wikilinkTargets: [], focusRequest: null, commentDraft: null,
    activeCommentThreadId: null, commentScrollTarget: null, comments: [],
    onCancelCommentDraft: vi.fn(), onChange: vi.fn(), onCloseCommentThread: vi.fn(), onCollabIssueChange: vi.fn(),
    onCommentDraft: vi.fn(), onDeleteCommentMessage: vi.fn(), onEditCommentMessage: vi.fn(), onPresenceChange: vi.fn(),
    onReopenCommentThread: vi.fn(), onResolvedCommentAnchorsChange: vi.fn(), onResolveCommentThread: vi.fn(),
    onSaveCommentDraft: vi.fn(), onSelectCommentThread: vi.fn(), onSendCommentReply: vi.fn(), onScrollChange: vi.fn(),
  }
  const show = (props: ComponentProps<typeof WorkspaceEditor>) =>
    <QueryClientProvider client={client}><RecentWriters.Provider value={scope}><WorkspaceEditor {...props}/></RecentWriters.Provider></QueryClientProvider>
  const { unmount, rerender } = render(show(props))
  return { client, unmount, view, props, update: (changes: Partial<typeof props>) => rerender(show({ ...props, ...changes })) }
}
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function socketAt(index: number) {
  const provider = connect.mock.contexts[index]
  if (!(provider instanceof WebsocketProvider)) throw new Error('Missing WebSocket provider')
  return provider
}

function liveScope() {
  const scope: WriterScope = { active: true, entries: new Map() }
  connect.mockImplementation(function (this: WebsocketProvider) {
    this.shouldConnect = true
    this.wsconnected = true
    this.wsLastMessageReceived = Date.now()
    this.emit('status', [{ status: 'connected' }])
  })
  return scope
}

it('hides idle presence, renews credentials on return and expires the previous writer', async () => {
  const scope = liveScope()
  const initialState = 'AAA'
  send.mockResolvedValueOnce(Response.json({ ...writable, initialState }))
    .mockResolvedValueOnce(Response.json({ ...writable, initialState, token: 'renewed' }))
  const first = setup(false, undefined, scope)
  await advance()
  const provider = socketAt(0)
  expect(provider.awareness.getLocalState()?.user).toBeTruthy()
  first.unmount()
  expect(provider.awareness.getLocalState()).toBeNull()
  expect(scope.entries.size).toBe(1)
  const second = setup(false, undefined, scope)
  await advance()
  expect(scope.entries.size).toBe(0)
  expect(provider.params.token).toBe('renewed')
  expect(provider.awareness.getLocalState()?.user).toBeTruthy()
  expect(connect).toHaveBeenCalledOnce()
  second.unmount()
  await advance(8000)
  expect(provider.shouldConnect).toBe(false)
  expect(scope.entries.size).toBe(0)
})

it.each(['offline', 'pagehide', 'logout', 'disconnect', 'locked', 'replaced', 'denied'])(
  'discards the previous writer on %s', async reason => {
    const scope = liveScope()
    send.mockResolvedValueOnce(Response.json({ ...writable, initialState: 'AAA' }))
    const first = setup(false, undefined, scope)
    await advance()
    const provider = socketAt(0)
    first.unmount()
    expect(scope.entries.size).toBe(1)
    if (reason === 'offline' || reason === 'pagehide') window.dispatchEvent(new Event(reason))
    if (reason === 'logout') await clearOffline()
    if (reason === 'disconnect') provider.emit('connection-close', [new CloseEvent('close', { code: 4403 }), provider])
    if (reason === 'locked' || reason === 'replaced' || reason === 'denied') {
      const replacement = new Y.Doc()
      replacement.getText('content').insert(0, 'new head')
      const initialState = Buffer.from(Y.encodeStateAsUpdate(replacement)).toString('base64url')
      replacement.destroy()
      send.mockResolvedValueOnce(reason === 'denied' ? Response.json({}, { status: 403 })
        : Response.json({ ...writable, locked: reason === 'locked', initialState }))
      const { view } = setup(false, undefined, scope)
      await advance()
      expect(view.current!.state.readOnly).toBe(reason !== 'replaced')
      if (reason !== 'denied') expect(view.current!.state.doc.toString()).toBe('new head')
      scope.active = false
    }
    expect(provider.shouldConnect).toBe(false)
    expect(scope.entries.size).toBe(0)
  },
)

it('opens a prepared session once and keeps the preview from replacing the live document', async () => {
  const client = new QueryClient()
  send.mockResolvedValueOnce(Response.json(writable))
  await prepareCollabSession(client, 'note', user.id)
  const { view } = setup(false, client)
  await advance()
  act(() => view.current!.dispatch({ changes: { from: 0, insert: 'typed' } }))
  await advance(50)
  expect(view.current!.state.doc.toString()).toBe('typed')
  expect(view.current!.state.readOnly).toBe(false)
  expect(send).toHaveBeenCalledOnce()
  expect(connect).toHaveBeenCalledOnce()
})

it('warns on exit while an edit has no recoverable copy and releases the guard when storage recovers', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view } = setup()
  await advance()
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const original = Storage.prototype.setItem
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith('classy-draft-')) throw new Error('Storage full')
    original.call(this, key, value)
  })
  try {
    act(() => view.current!.dispatch({ changes: { from: 0, insert: 'one' } }))
    expect(canUnload()).toBe(false)
  } finally {
    storage.mockRestore()
  }
  act(() => view.current!.dispatch({ changes: { from: 3, insert: ' two' } }))
  expect(canUnload()).toBe(true)
  expect(JSON.parse(localStorage.getItem('classy-draft-author:note')!).text).toBe('one two')
})

it('keeps the same document and socket when the status handler changes', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view, update } = setup()
  await advance()
  const editor = view.current
  const notify = vi.fn()
  update({ onCollabIssueChange: notify, onScrollChange: vi.fn(), comments: [] })
  await advance()
  expect(connect).toHaveBeenCalledOnce()
  expect(view.current).toBe(editor)
  act(() => { window.dispatchEvent(new Event('offline')) })
  expect(notify).toHaveBeenCalledWith('offline')
})

it('cancels scheduled server checks when the document goes offline while keeping the journal live', async () => {
  send.mockImplementation(async () => Response.json(writable))
  connect.mockImplementation(function (this: WebsocketProvider) { this.emit('status', [{ status: 'connected' }]) })
  const { view } = setup()
  await advance()
  act(() => view.current!.dispatch({ changes: { from: 0, insert: 'one' } }))
  act(() => { window.dispatchEvent(new Event('offline')) })
  act(() => view.current!.dispatch({ changes: { from: 3, insert: ' two' } }))
  await advance(2000)
  expect(send.mock.calls.filter(([url]) => String(url).endsWith('/head'))).toHaveLength(0)
  expect(JSON.parse(localStorage.getItem('classy-draft-author:note')!).text).toBe('one two')
})

it.each(['saved', 'busy', 'closed'])('retries a busy checkpoint once while the note is open (%s)', async outcome => {
  let reads = 0
  send.mockImplementation(async url => {
    if (!String(url).endsWith('/head')) return Response.json(writable)
    return ++reads === 1 || outcome === 'busy' ? new Response(null, { status: 503 }) : Response.json({ text: 'pending' })
  })
  const { view, unmount } = setup()
  await advance()
  act(() => {
    socketAt(0).emit('status', [{ status: 'connected' }])
    view.current!.dispatch({ changes: { from: 0, insert: 'pending' } })
  })
  await advance(2000)
  const draft = () => localStorage.getItem('classy-draft-author:note')
  expect(draft()).toContain('pending')
  if (outcome === 'closed') unmount()
  await advance(6000)
  expect(reads).toBe(outcome === 'closed' ? 1 : 2)
  if (outcome === 'saved') expect(draft()).toBeNull()
  else expect(draft()).toContain('pending')
})

it('waits for the existing socket during transient backoff and checks the saved copy after reconnection', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view } = setup()
  await advance()
  const socket = socketAt(0)
  act(() => {
    socket.emit('status', [{ status: 'disconnected' }])
    view.current!.dispatch({ changes: { from: 0, insert: 'pending' } })
  })
  expect(view.current!.dom.dataset.offline).toBeUndefined()
  await advance(2000)
  expect(send.mock.calls.some(([url]) => String(url).endsWith('/head'))).toBe(false)
  act(() => { socket.emit('status', [{ status: 'connected' }]) })
  await advance(2000)
  expect(send.mock.calls.filter(([url]) => String(url).endsWith('/head'))).toHaveLength(1)
  expect(send.mock.calls.some(([url]) => String(url).includes('navigation/session'))).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
})

it('never restarts recovery after an access denial, even when network events fire', async () => {
  send.mockImplementation(async url => String(url).includes('navigation') ? Response.json({ user }) : new Response('', { status: 403 }))
  const { view } = setup()
  await advance()
  window.dispatchEvent(new Event('offline'))
  window.dispatchEvent(new Event('online'))
  await advance(5000)
  expect(view.current?.state.readOnly).toBe(true)
  expect(send).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
})

function checkpoint(text: string) {
  const doc = new Y.Doc()
  doc.getText('content').insert(0, text)
  const state = pendingEdits(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  return state
}

it('rechecks permission both ways without a lock change and waits for a fresh token', async () => {
  const text = 'Read me'
  const session = { ...writable, initialState: checkpoint(text), initialContent: text }
  const grant = pending<Response>()
  send.mockResolvedValueOnce(Response.json({ ...session, locked: true }))
    .mockReturnValueOnce(grant.promise)
    .mockResolvedValueOnce(Response.json({ ...session, locked: true }))
  const { view, props, update } = setup(false, undefined, null, false)
  await advance()
  const editor = view.current!
  expect(editor.state.readOnly).toBe(true)
  update({ note: { ...props.note, permissions: { ...props.note.permissions, canEditContent: true } }, editable: true })
  await advance()
  expect(editor.state.readOnly).toBe(true)
  expect(connect).not.toHaveBeenCalled()
  grant.resolve(Response.json(session))
  await advance()
  expect(editor.state.readOnly).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
  update({ note: props.note, editable: false })
  expect(editor.state.readOnly).toBe(true)
  await advance()
  expect(view.current).toBe(editor)
  expect(send).toHaveBeenCalledTimes(3)
  expect(socketAt(0).shouldConnect).toBe(false)
})

it('keeps the selection and applies intervening edits before attaching the new writer', async () => {
  const text = 'Current\r\nBody'
  const locked = text + ' from peer'
  const unlocked = locked + '\r\nNew line'
  const lock = pending<Response>()
  const unlock = pending<Response>()
  send.mockResolvedValueOnce(Response.json({ ...writable, initialState: checkpoint(text) }))
    .mockReturnValueOnce(lock.promise).mockReturnValueOnce(unlock.promise)
  const { view, props, update } = setup()
  await advance()
  const editor = view.current!
  const old = socketAt(0)
  act(() => editor.dispatch({ selection: { anchor: 2, head: 6 } }))

  update({ note: { ...props.note, locked: true }, editable: false })
  await advance()
  expect(view.current === editor).toBe(true)
  expect(editor.state.readOnly).toBe(true)
  expect(editor.state.doc.toString()).toBe(text)
  expect(old.doc.isDestroyed).toBe(true)
  lock.resolve(Response.json({ ...writable, initialState: checkpoint(locked), locked: true }))
  await advance()
  expect(editor.state.doc.toString()).toBe(locked)
  expect(editor.state.readOnly).toBe(true)

  update({ note: props.note, editable: true })
  await advance()
  expect(editor.state.readOnly).toBe(true)
  expect(connect).toHaveBeenCalledOnce()
  unlock.resolve(Response.json({ ...writable, initialState: checkpoint(unlocked) }))
  await advance()
  expect(editor.state.readOnly).toBe(false)
  expect(editor.state.selection.main).toMatchObject({ anchor: 2, head: 6 })
  expect(editor.state.doc.toString()).toBe(unlocked)
  expect(props.onChange).not.toHaveBeenCalled()
  const fresh = socketAt(1).doc.getText('content')
  expect(fresh.toString()).toBe(unlocked)
  act(() => editor.dispatch({ changes: { from: unlocked.length, insert: ' after' } }))
  expect(fresh.toString()).toBe(unlocked + ' after')
  act(() => fresh.insert(0, 'remote '))
  expect(editor.state.doc.toString()).toBe('remote ' + unlocked + ' after')
})

it('ignores a late unlock after the note was locked again', async () => {
  const response = pending<Response>()
  const locked = { ...writable, locked: true, initialState: checkpoint('Locked') }
  send.mockResolvedValueOnce(Response.json(locked))
    .mockReturnValueOnce(response.promise).mockResolvedValueOnce(Response.json(locked))
  const { view, props, update } = setup(true)
  await advance()
  update({ note: { ...props.note, locked: false }, editable: true })
  await advance()
  update({ note: props.note, editable: false })
  await advance()
  response.resolve(Response.json(writable))
  await advance()
  expect(send).toHaveBeenCalledTimes(3)
  expect(connect).not.toHaveBeenCalled()
  expect(view.current?.state.readOnly).toBe(true)
  expect(view.current?.state.doc.toString()).toBe('Locked')
})

it('waits for the server to confirm an optimistic unlock before requesting a writer', async () => {
  let locked = true
  send.mockImplementation(async () => Response.json({ ...writable, locked }))
  const { client, view, props, update } = setup(true)
  await advance()
  const request = pending<void>()
  const mutation = client.getMutationCache().build(client, {
    mutationKey: queryKeys.workspaceEntries(props.note.workspaceId),
    mutationFn: () => request.promise,
  })
  const write = mutation.execute(undefined)
  update({ note: { ...props.note, locked: false }, editable: true })
  await advance()
  expect(view.current!.state.readOnly).toBe(true)
  expect(send).toHaveBeenCalledOnce()
  locked = false
  request.resolve()
  await write
  await advance()
  expect(view.current!.state.readOnly).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
})

it.each(['existing', 'new'])('keeps an unfinished %s property visible and discardable across a lock', async kind => {
  const content = '---\ntitle: Original\n---\nBody'
  const initialState = checkpoint(content)
  let locked = false
  send.mockImplementation(async () => Response.json({ ...writable, initialState, locked }))
  const { view, props, update } = setup()
  await advance(100)
  if (kind === 'new') {
    act(() => view.current!.dispatch({ effects: draft.of(true) }))
    await advance()
    fireEvent.input(screen.getByLabelText('New property name'), { target: { value: 'status' } })
  }
  const value = screen.getByLabelText(kind === 'existing' ? 'title' : 'New property value')
  fireEvent.input(value, { target: { value: 'unsent' } })
  await advance()
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(canUnload()).toBe(false)
  locked = true
  update({ note: { ...props.note, locked }, editable: false })
  await advance(100)
  expect(view.current!.state.readOnly).toBe(true)
  expect(view.current!.state.doc.toString()).toBe(content)
  expect(screen.getByDisplayValue('unsent')).toBeTruthy()
  expect(canUnload()).toBe(false)
  fireEvent.click(screen.getByText('Discard edit'))
  await advance()
  expect(canUnload()).toBe(true)
  expect(screen.queryByDisplayValue('unsent')).toBeNull()
  locked = false
  update({ note: props.note, editable: true })
  await advance(100)
  expect(view.current!.state.readOnly).toBe(false)
  expect(screen.queryByDisplayValue('unsent')).toBeNull()
  expect(view.current!.state.doc.toString()).toBe(content)
})

it('keeps the unsaved copy locked in view if storage fails before an access recheck', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view } = setup()
  await advance()
  const socket = socketAt(0)
  const error = vi.spyOn(toast, 'error')
  const writeText = vi.fn(async (_value: string) => {})
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage full') })
  try {
    act(() => {
      view.current!.dispatch({ changes: { from: 0, insert: 'only copy' } })
      socket.emit('connection-close', [new CloseEvent('close', { code: 4001 }), socket])
    })
    await advance(5000)
    expect(view.current!.state.doc.toString()).toBe('only copy')
    expect(view.current!.state.readOnly).toBe(true)
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    expect(connect).toHaveBeenCalledOnce()
    const notice = error.mock.calls.find(([, options]) => options?.dismissible === false)?.[1]
    const action = notice?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('Missing retry')
    render(<>{typeof notice?.description !== 'function' && notice?.description}
      <button onClick={action.onClick}>{action.label}</button></>)
    fireEvent.click(screen.getByRole('button', { name: 'Copy Markdown' }))
    expect(writeText).toHaveBeenCalledWith('only copy')
    const retry = screen.getByRole('button', { name: 'Retry' })
    expect(fireEvent.click(retry)).toBe(false)
    expect(view.current?.state.doc.toString()).toBe('only copy')
    expect(send).toHaveBeenCalledOnce()
    storage.mockRestore()
    send.mockResolvedValueOnce(Response.json({ ...writable, locked: true }))
    fireEvent.click(retry)
    await advance()
    expect(JSON.parse(localStorage.getItem('classy-draft-author:note') ?? 'null')).toMatchObject({ text: 'only copy' })
    expect(view.current?.state.readOnly).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls.some(([url]) => String(url).endsWith('/operations'))).toBe(false)
    expect(connect).toHaveBeenCalledOnce()
  } finally {
    storage.mockRestore()
    error.mockRestore()
  }
})

it('warns once if the account cannot store a recovery copy and clears the warning when saved', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view } = setup()
  await advance()
  const error = vi.spyOn(toast, 'error')
  const dismiss = vi.spyOn(toast, 'dismiss')
  const insert = (text: string) => act(() => view.current!.dispatch({ changes: { from: 0, insert: text } }))
  try {
    localStorage.removeItem('classy-offline-account')
    insert('first')
    insert('second')
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Copy your changes'), expect.objectContaining({ duration: Infinity }))
    expect(localStorage.getItem('classy-draft-author:note')).toBeNull()
    const id = error.mock.calls[0][1]?.id
    expect(id).toBeDefined()
    expect(dismiss).not.toHaveBeenCalledWith(id)
    localStorage.setItem('classy-offline-account', user.id)
    insert('third')
    expect(dismiss).toHaveBeenCalledWith(id)
  } finally {
    error.mockRestore()
    dismiss.mockRestore()
  }
})

it('keeps an open conflict review through a network interruption and respects cancel', async () => {
  store(user.id, 'note', { workspace: 'space', before: 'base', text: 'local' })
  send.mockImplementation(async url => {
    if (String(url).includes('navigation')) return Response.json({ user })
    if (String(url).endsWith('/head')) return Response.json({ rev: 1, text: 'remote' })
    return Response.json(writable)
  })
  const { view } = setup()
  await advance()
  const dialog = screen.getByRole('dialog')
  fireEvent.change(screen.getByLabelText('Your offline copy'), { target: { value: 'proposed merge' } })
  act(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  await advance(5000)
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(screen.getByLabelText('Your offline copy')).toHaveProperty('value', 'proposed merge')
  expect(send.mock.calls.filter(([url]) => String(url).includes('/api/collab/'))).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Later' }))
  await advance(5000)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(view.current?.state.readOnly).toBe(true)
  expect(view.current?.state.doc.toString()).toBe('local')
  expect(send.mock.calls.some(([url]) => String(url).endsWith('/operations'))).toBe(false)
})

it('protects unfinished workspace property input until it is committed or discarded', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view, unmount } = setup()
  await advance()
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const dispatch = (value: Parameters<typeof draft.of>[0]) =>
    act(() => view.current!.dispatch({ effects: draft.of(value) }))
  dispatch(true)
  expect(canUnload()).toBe(true)
  dispatch({ name: 'status' })
  expect(canUnload()).toBe(false)
  dispatch(false)
  expect(canUnload()).toBe(true)
  dispatch(true)
  dispatch({ input: 'pending' })
  expect(canUnload()).toBe(false)
  unmount()
  expect(canUnload()).toBe(true)
})

it('focuses a still-loading note when its requested editor becomes writable', async () => {
  const request = pending<Response>()
  send.mockReturnValueOnce(request.promise)
  const { view, update } = setup()
  const dismiss = vi.fn()
  update({ focusRequest: { noteId: 'note', dismiss } })
  await advance(300)
  expect(view.current?.state.readOnly).toBe(true)
  expect(dismiss).not.toHaveBeenCalled()
  request.resolve(Response.json(writable))
  await advance()
  expect(view.current?.state.readOnly).toBe(false)
  await advance(300)
  expect(view.current?.hasFocus).toBe(true)
  expect(dismiss).toHaveBeenCalledOnce()
  expect(send.mock.calls.filter(([url]) => String(url).includes('/api/collab/'))).toHaveLength(1)
  expect(connect).toHaveBeenCalledOnce()
})

it('does not steal focus after the user dismisses a note focus request', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view, update } = setup()
  await advance()
  update({ focusRequest: { noteId: 'note', dismiss: vi.fn() } })
  update({ focusRequest: null })
  await advance(300)
  expect(view.current?.hasFocus).toBe(false)
})

it('consumes the new-note request without taking focus back from another input', async () => {
  send.mockImplementation(async () => Response.json(writable))
  const { view, update } = setup()
  const input = document.body.appendChild(document.createElement('input'))
  try {
    const dismiss = vi.fn()
    update({ focusRequest: { noteId: 'note', dismiss } })
    input.focus()
    await advance()
    await advance(300)
    expect(dismiss).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(input)
    expect(view.current?.hasFocus).toBe(false)
  } finally {
    input.remove()
  }
})

it('recovers an initially unavailable session without requiring navigation or a reload', async () => {
  send.mockRejectedValueOnce(new TypeError('Disconnected'))
    .mockImplementation(async url => Response.json(String(url).includes('navigation') ? { user } : writable))
  const { view } = setup()
  await advance()
  expect(view.current?.state.readOnly).toBe(true)
  window.dispatchEvent(new Event('online'))
  await advance(3000)
  expect(view.current?.state.readOnly).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
})

it('reconnects before a prefetched note has painted its first preview', async () => {
  const client = new QueryClient()
  send.mockRejectedValueOnce(new TypeError('Disconnected during prefetch'))
    .mockRejectedValueOnce(new TypeError('Still offline'))
    .mockImplementation(async url => Response.json(String(url).includes('navigation') ? { user } : writable))
  await prepareCollabSession(client, 'note', user.id)
  const { view } = setup(false, client)
  await advance()
  expect(view.current).toBeNull()
  window.dispatchEvent(new Event('online'))
  await advance(50)
  expect(view.current?.state.readOnly).toBe(false)
  expect(connect).toHaveBeenCalledOnce()
})

it('preserves comment highlights when reopening a large offline insertion', async () => {
  const before = 'Read approved wording here.'
  const doc = new Y.Doc()
  const text = doc.getText('content')
  text.insert(0, before)
  const thread = {
    id: 'review', noteId: 'note', createdText: 'approved wording',
    anchorStart: encodeYjsRelativePosition(Y.createRelativePositionFromTypeIndex(text, 5, 0)),
    anchorEnd: encodeYjsRelativePosition(Y.createRelativePositionFromTypeIndex(text, 21, -1)),
    createdAt: '', updatedAt: '', createdBy: user, messages: [],
    resolvedAt: null, resolvedBy: null, resolvedByUserId: null,
  }
  const initialState = pendingEdits(Y.encodeStateAsUpdate(doc))
  doc.destroy()
  const copy = before + 'z'.repeat(1025)
  store(user.id, 'note', { workspace: 'space', before, text: copy })
  send.mockResolvedValueOnce(Response.json({ ...writable, initialState, initialContent: before, offline: true }))
  const { view, update } = setup()
  const scroll = vi.spyOn(EditorView, 'scrollIntoView')
  try {
    update({ comments: [thread], commentScrollTarget: { threadId: thread.id, version: 1 } })
    expect(scroll).not.toHaveBeenCalledWith(5, { y: 'center' })
    await advance(80)
    expect(scroll).toHaveBeenCalledWith(5, { y: 'center' })
  } finally {
    scroll.mockRestore()
  }
  expect(view.current?.state.doc.toString()).toBe(copy)
  expect(view.current?.dom.querySelector('.cm-commentRange')?.textContent).toBe(thread.createdText)
})

it('never opens a session under a different author after the active account changed', async () => {
  send.mockResolvedValueOnce(Response.json({ ...writable, user: { ...user, id: 'other' } }))
  const { view } = setup()
  await advance()
  expect(view.current?.state.readOnly).toBe(true)
  expect(connect).not.toHaveBeenCalled()
  expect(new Headers(send.mock.calls[0][1]?.headers).get('X-Classy-Account')).toBe(user.id)
})

it('does not revive a disposed preview from a late response', async () => {
  const request = pending<Response>()
  send.mockReturnValueOnce(request.promise)
  const { unmount } = setup()
  unmount()
  request.resolve(Response.json(writable))
  await advance(10_000)
  expect(connect).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledOnce()
})

it('offers a read-only comparison when access changes while this tab has an offline draft', async () => {
  const warn = vi.spyOn(toast, 'warning')
  store(user.id, 'note', { workspace: 'space', before: '', text: 'My offline changes' })
  send.mockResolvedValueOnce(Response.json({ ...writable, locked: true }))
  const { view } = setup()
  await advance()
  try {
    expect(view.current?.state.readOnly).toBe(true)
    expect(connect).not.toHaveBeenCalled()
    const action = warn.mock.calls.find(([, options]) => options?.id === 'draft-note')?.[1]?.action
    expect(action).toMatchObject({ label: 'Review' })
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw new Error('Missing action')
    render(<button onClick={action.onClick}>{action.label}</button>)
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect((screen.getByDisplayValue('My offline changes') as HTMLTextAreaElement).readOnly).toBe(true)
    expect(screen.queryByText('Keep current')).toBeNull()
    expect(send.mock.calls.some(([url]) => String(url).endsWith('/operations'))).toBe(false)
  } finally {
    warn.mockRestore()
  }
})
