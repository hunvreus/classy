import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requireAgentContext, requireAgentNoteAccess, type AgentContext } from '@/server/agents/service'
import { ApiError, requireSession } from '@/server/api'
import {
  createCommentMessageForAgent,
  createCommentMessageForUser,
  createCommentThreadForAgent,
  createCommentThreadForUser,
  deleteCommentMessageForUser,
  resolveCommentThreadForUser,
  updateCommentMessageForUser,
} from '@/server/comments/service'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { endpoint as AgentCommentsRoute } from '@/server/http/routes/agent/notes/$noteId/comments'
import { endpoint as CommentsRoute } from '@/server/http/routes/workspaces/$workspaceId/notes/$noteId/comments'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/agents/service', async () => {
  const actual = await vi.importActual<typeof import('@/server/agents/service')>('@/server/agents/service')
  return {
    ...actual,
    requireAgentContext: vi.fn(),
    requireAgentNoteAccess: vi.fn(),
  }
})

vi.mock('@/server/comments/service', () => ({
  createCommentMessageForAgent: vi.fn(),
  createCommentMessageForUser: vi.fn(),
  createCommentThreadForAgent: vi.fn(),
  createCommentThreadForUser: vi.fn(),
  deleteCommentMessageForUser: vi.fn(),
  listCommentThreadsForAgent: vi.fn(),
  listCommentThreadsForUser: vi.fn(),
  resolveCommentThreadForUser: vi.fn(),
  updateCommentMessageForUser: vi.fn(),
}))

vi.mock('@/server/workspace/events', () => ({
  publishWorkspaceEvent: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const requireAgentContextMock = vi.mocked(requireAgentContext)
const requireAgentNoteAccessMock = vi.mocked(requireAgentNoteAccess)
const createCommentThreadForUserMock = vi.mocked(createCommentThreadForUser)
const createCommentMessageForUserMock = vi.mocked(createCommentMessageForUser)
const resolveCommentThreadForUserMock = vi.mocked(resolveCommentThreadForUser)
const updateCommentMessageForUserMock = vi.mocked(updateCommentMessageForUser)
const deleteCommentMessageForUserMock = vi.mocked(deleteCommentMessageForUser)
const createCommentThreadForAgentMock = vi.mocked(createCommentThreadForAgent)
const createCommentMessageForAgentMock = vi.mocked(createCommentMessageForAgent)
const publishWorkspaceEventMock = vi.mocked(publishWorkspaceEvent)

type WorkspaceCommentsHandler = (context: {
  params: { noteId: string; workspaceId: string }
  request: Request
}) => Promise<Response>

type AgentCommentsHandler = (context: {
  params: { noteId: string }
  request: Request
}) => Promise<Response>

const commentsHandlers = CommentsRoute.handlers as {
  DELETE: WorkspaceCommentsHandler
  PATCH: WorkspaceCommentsHandler
  POST: WorkspaceCommentsHandler
}
const agentCommentsHandlers = AgentCommentsRoute.handlers as {
  POST: AgentCommentsHandler
}

const agentContext = { agent: { id: 'agent_1' } } as AgentContext
const noteAccess = { note: { id: 'note_1', workspaceId: 'workspace_1' } }
const threadDto = {
  anchorEnd: 'to',
  anchorStart: 'from',
  createdAt: '2026-06-01T00:00:00.000Z',
  createdBy: {
    email: null,
    handle: 'user',
    id: 'user_1',
    image: null,
    kind: 'user' as const,
    name: 'User',
  },
  createdText: 'Selected text',
  id: 'thread_1',
  messages: [
    {
      body: 'Comment',
      canManage: true,
      createdAt: '2026-06-01T00:00:00.000Z',
      id: 'message_1',
      threadId: 'thread_1',
      updatedAt: '2026-06-01T00:00:00.000Z',
      user: {
        email: null,
        handle: 'user',
        id: 'user_1',
        image: null,
        kind: 'user' as const,
        name: 'User',
      },
    },
  ],
  noteId: 'note_1',
  resolvedAt: null,
  resolvedBy: null,
  resolvedByUserId: null,
  updatedAt: '2026-06-01T00:00:00.000Z',
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://classy.test${path}`, init)
}

function jsonRequest(path: string, method: string, body: unknown, headers?: HeadersInit) {
  return request(path, {
    body: JSON.stringify(body),
    headers: { ...headers, 'Content-Type': 'application/json' },
    method,
  })
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

function expectNoUserCommentMutations() {
  expect(createCommentThreadForUserMock).not.toHaveBeenCalled()
  expect(createCommentMessageForUserMock).not.toHaveBeenCalled()
  expect(resolveCommentThreadForUserMock).not.toHaveBeenCalled()
  expect(updateCommentMessageForUserMock).not.toHaveBeenCalled()
  expect(deleteCommentMessageForUserMock).not.toHaveBeenCalled()
  expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
}

function expectNoAgentCommentMutations() {
  expect(createCommentThreadForAgentMock).not.toHaveBeenCalled()
  expect(createCommentMessageForAgentMock).not.toHaveBeenCalled()
  expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
}

function expectCommentInvalidated() {
  expect(publishWorkspaceEventMock).toHaveBeenCalledTimes(1)
  expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
    noteId: 'note_1',
    type: 'comments.invalidate',
    workspaceId: 'workspace_1',
  })
}

describe('comment routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
    requireAgentContextMock.mockResolvedValue(agentContext)
    requireAgentNoteAccessMock.mockResolvedValue(noteAccess as Awaited<ReturnType<typeof requireAgentNoteAccess>>)
  })

  it('creates comment threads for users and publishes comment invalidation', async () => {
    createCommentThreadForUserMock.mockResolvedValueOnce(threadDto as Awaited<ReturnType<typeof createCommentThreadForUser>>)

    const response = await commentsHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'POST', {
        anchorEnd: 'to',
        anchorStart: 'from',
        body: ' Comment ',
        createdText: 'Selected text',
      }),
    })

    await expect(response.json()).resolves.toEqual(threadDto)
    expect(response.status).toBe(201)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(createCommentThreadForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', {
      anchorEnd: 'to',
      anchorStart: 'from',
      body: 'Comment',
      createdText: 'Selected text',
    })
    expectCommentInvalidated()
  })

  it('creates comment replies for users and publishes comment invalidation', async () => {
    createCommentMessageForUserMock.mockResolvedValueOnce(threadDto as Awaited<ReturnType<typeof createCommentMessageForUser>>)

    const response = await commentsHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'POST', {
        body: 'Reply',
        threadId: 'thread_1',
      }),
    })

    await expect(response.json()).resolves.toEqual(threadDto)
    expect(response.status).toBe(201)
    expect(createCommentMessageForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', 'thread_1', 'Reply')
    expect(createCommentThreadForUserMock).not.toHaveBeenCalled()
    expectCommentInvalidated()
  })

  it('resolves comment threads for users and publishes comment invalidation', async () => {
    const response = await commentsHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'PATCH', {
        resolved: true,
        threadId: 'thread_1',
      }),
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(resolveCommentThreadForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', 'thread_1', true)
    expect(updateCommentMessageForUserMock).not.toHaveBeenCalled()
    expectCommentInvalidated()
  })

  it('updates comment messages for users and publishes comment invalidation', async () => {
    updateCommentMessageForUserMock.mockResolvedValueOnce(threadDto as Awaited<ReturnType<typeof updateCommentMessageForUser>>)

    const response = await commentsHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'PATCH', {
        body: 'Updated',
        messageId: 'message_1',
      }),
    })

    await expect(response.json()).resolves.toEqual(threadDto)
    expect(updateCommentMessageForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', 'message_1', 'Updated')
    expect(resolveCommentThreadForUserMock).not.toHaveBeenCalled()
    expectCommentInvalidated()
  })

  it('deletes comment messages for users and publishes comment invalidation', async () => {
    deleteCommentMessageForUserMock.mockResolvedValueOnce('thread_1')

    const response = await commentsHandlers.DELETE({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'DELETE', {
        messageId: 'message_1',
      }),
    })

    await expect(response.json()).resolves.toEqual({ threadId: 'thread_1' })
    expect(deleteCommentMessageForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', 'message_1')
    expectCommentInvalidated()
  })

  it('rejects invalid user comment JSON before mutation services run', async () => {
    const response = await commentsHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1/comments', {
        body: '{',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid JSON body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoUserCommentMutations()
  })

  it('rejects invalid user comment payloads before mutation services run', async () => {
    const response = await commentsHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'PATCH', {}),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoUserCommentMutations()
  })

  it('wraps missing-session errors before user comment body validation', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await commentsHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'POST', {}),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoUserCommentMutations()
  })

  it('does not publish comment events when user comment services reject', async () => {
    createCommentMessageForUserMock.mockRejectedValueOnce(new ApiError(404, 'Comment thread not found'))

    const response = await commentsHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/notes/note_1/comments', 'POST', {
        body: 'Reply',
        threadId: 'thread_1',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Comment thread not found',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })

  it('creates comment threads for agents and publishes comment invalidation from the authorized note', async () => {
    createCommentThreadForAgentMock.mockResolvedValueOnce(threadDto as Awaited<ReturnType<typeof createCommentThreadForAgent>>)

    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {
        anchorEnd: 'to',
        anchorStart: 'from',
        body: 'Comment',
        createdText: 'Selected text',
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(threadDto)
    expect(response.status).toBe(201)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(requireAgentNoteAccessMock).toHaveBeenCalledWith(agentContext, 'note_1', 'comment')
    expect(createCommentThreadForAgentMock).toHaveBeenCalledWith('agent_1', 'note_1', {
      anchorEnd: 'to',
      anchorStart: 'from',
      body: 'Comment',
      createdText: 'Selected text',
    })
    expectCommentInvalidated()
  })

  it('creates comment replies for agents and publishes comment invalidation', async () => {
    createCommentMessageForAgentMock.mockResolvedValueOnce(threadDto as Awaited<ReturnType<typeof createCommentMessageForAgent>>)

    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {
        body: 'Reply',
        threadId: 'thread_1',
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(threadDto)
    expect(response.status).toBe(201)
    expect(createCommentMessageForAgentMock).toHaveBeenCalledWith('agent_1', 'note_1', 'thread_1', 'Reply')
    expect(createCommentThreadForAgentMock).not.toHaveBeenCalled()
    expectCommentInvalidated()
  })

  it('wraps agent access errors before agent comment body validation', async () => {
    requireAgentNoteAccessMock.mockRejectedValueOnce(new ApiError(404, 'Note not found'))

    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {}, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Note not found',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoAgentCommentMutations()
  })

  it('wraps agent auth errors before agent comment access or body validation', async () => {
    requireAgentContextMock.mockRejectedValueOnce(new ApiError(401, 'Agent token required'))

    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {}, { authorization: 'Bearer invalid' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Agent token required',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(requireAgentNoteAccessMock).not.toHaveBeenCalled()
    expectNoAgentCommentMutations()
  })

  it('rejects invalid agent comment payloads before mutation services run', async () => {
    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {}, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(requireAgentNoteAccessMock).toHaveBeenCalledWith(agentContext, 'note_1', 'comment')
    expectNoAgentCommentMutations()
  })

  it('does not publish comment events when agent comment services reject', async () => {
    createCommentMessageForAgentMock.mockRejectedValueOnce(new ApiError(404, 'Comment thread not found'))

    const response = await agentCommentsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/comments', 'POST', {
        body: 'Reply',
        threadId: 'thread_1',
      }, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Comment thread not found',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })
})
