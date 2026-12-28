// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useNoteComments } from '@/features/workspace/comments/use-note-comments'
import { queryKeys } from '@/lib/query'
import type { CommentThread } from '@/lib/workspace/types'
import { pending } from '../pending'

const { createCommentMessage, createCommentThread, loadComments } = vi.hoisted(() => ({
  createCommentMessage: vi.fn(), createCommentThread: vi.fn(), loadComments: vi.fn(),
}))
vi.mock('@/lib/comments/api', () => ({ createCommentMessage, createCommentThread, loadComments }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const user = { id: 'rae', name: 'Rae', image: null, handle: 'rae', email: null }
const date = '2026-02-01T12:00:00Z'
const draft = { anchorStart: 'a', anchorEnd: 'b', selectedText: 'Hello' }
function thread(noteId = 'a', ids = ['root']): CommentThread {
  return {
    id: 'conversation-' + noteId, noteId, anchorStart: 'a', anchorEnd: 'b', createdText: 'Hello',
    createdAt: date, updatedAt: date, createdBy: user, resolvedBy: null, resolvedAt: null, resolvedByUserId: null,
    messages: ids.map(id => ({
      id, threadId: 'conversation-' + noteId, user, body: id, createdAt: date, updatedAt: date, canManage: true,
    })),
  }
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const key = queryKeys.noteComments('space', 'a')
  client.setQueryData(key, [thread()])
  client.setQueryData(queryKeys.noteComments('space', 'b'), [thread('b')])
  loadComments.mockImplementation(async (space, id) => ({ threads: client.getQueryData(queryKeys.noteComments(space, id)) }))
  const state = { draft, activeThreadId: 'conversation-a', setActiveThreadId: vi.fn(), setDraft: vi.fn() }
  const view = renderHook((id: string) => useNoteComments({ user, workspaceId: 'space', note: { id, deletedAt: null }, state }), {
    initialProps: 'a', wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  return { ...view, client, state, key }
}

it('keeps a pending reply over a live refresh and drops only that reply on failure', async () => {
  const send = pending<CommentThread>()
  createCommentMessage.mockReturnValue(send.promise)
  const { result, key, client } = setup()
  act(() => { void result.current.submit({ kind: 'reply', threadId: 'conversation-a', body: 'pending' }) })
  const bodies = () => result.current.threads[0].messages.map(m => m.body)
  await waitFor(() => expect(bodies()).toEqual(['root', 'pending']))
  act(() => { client.setQueryData(key, [thread('a', ['root', 'remote'])]) })
  await waitFor(() => expect(bodies()).toEqual(['root', 'remote', 'pending']))
  await act(async () => { send.reject(new Error('Failed')) })
  await waitFor(() => expect(bodies()).toEqual(['root', 'remote']))
})

it('does not clear another draft or activate a thread after changing notes', async () => {
  const send = pending<CommentThread>()
  createCommentThread.mockReturnValue(send.promise)
  const { result, rerender, state, client, key } = setup()
  act(() => { void result.current.submit({ kind: 'create', draft, body: 'new' }) })
  await waitFor(() => expect(createCommentThread).toHaveBeenCalledTimes(1))
  rerender('b')
  state.setDraft.mockClear()
  state.setActiveThreadId.mockClear()
  await act(async () => { send.resolve({ ...thread('a'), id: 'saved' }) })
  await waitFor(() => expect(client.getQueryData<CommentThread[]>(key)?.map(t => t.id)).toContain('saved'))
  expect(state.setDraft).not.toHaveBeenCalled()
  expect(state.setActiveThreadId).not.toHaveBeenCalled()
  expect(result.current.threads.map(t => t.id)).toEqual(['conversation-b'])
})

it('never associates a deleted reply’s local editor state with the next reply', async () => {
  const { result, key, client } = setup()
  const before = thread('a', ['root', 'removed', 'kept'])
  before.messages[1].clientId = 'local-removed'
  before.messages[2].clientId = 'local-kept'
  act(() => { client.setQueryData(key, [before]) })
  await waitFor(() => expect(result.current.threads[0].messages).toHaveLength(3))
  act(() => { client.setQueryData(key, [thread('a', ['root', 'kept'])]) })
  await waitFor(() => expect(result.current.threads[0].messages).toHaveLength(2))
  expect(result.current.threads[0].messages[1].clientId).toBe('local-kept')
})
