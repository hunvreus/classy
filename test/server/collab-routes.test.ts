import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import { getCollabSessionData } from '@/server/collab/session'
import { issueCollabToken } from '@/server/collab/token'
import { endpoint as CollabRoute } from '@/server/http/routes/collab/$noteId'
import { endpoint as CollabSessionRoute } from '@/server/http/routes/collab/$noteId/session'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/collab/session', () => ({
  getCollabSessionData: vi.fn(),
}))

vi.mock('@/server/collab/token', () => ({
  issueCollabToken: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const getCollabSessionDataMock = vi.mocked(getCollabSessionData)
const issueCollabTokenMock = vi.mocked(issueCollabToken)

type CollabHandler = (context: {
  params: { noteId: string }
  request: Request
}) => Promise<Response>

const collabHandlers = CollabRoute.handlers as { GET: CollabHandler }
const collabSessionHandlers = CollabSessionRoute.handlers as { GET: CollabHandler }

const baseCollab = {
  endpoint: 'ws://127.0.0.1:1234',
  initialContent: '# Hello',
  initialState: 'state_1',
  noteId: 'note_resolved',
  room: 'note:note_resolved',
}

describe('collab routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useRealTimers()
    requireSessionMock.mockResolvedValue({
      user: {
        email: ' user@example.com ',
        handle: ' user-handle ',
        id: 'user_1',
        image: ' https://example.com/avatar.png ',
        name: ' User One ',
      },
    } as Awaited<ReturnType<typeof requireSession>>)
  })

  it('returns the collab upgrade-required sentinel after session auth', async () => {
    const response = await collabHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1'),
    })

    await expect(response.json()).resolves.toEqual({ error: 'Upgrade Required' })
    expect(response.status).toBe(426)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(requireSessionMock).toHaveBeenCalledOnce()
  })

  it('wraps missing-session errors on the collab sentinel route', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await collabHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1'),
    })
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('returns a locked collab session without token, expiry, or user payload', async () => {
    getCollabSessionDataMock.mockResolvedValueOnce({
      ...baseCollab,
      locked: true,
    })

    const response = await collabSessionHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1/session'),
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      endpoint: 'ws://127.0.0.1:1234',
      initialContent: '# Hello',
      initialState: 'state_1',
      locked: true,
      room: 'note:note_resolved',
    })
    expect(body).not.toHaveProperty('expiresAt')
    expect(body).not.toHaveProperty('token')
    expect(body).not.toHaveProperty('user')
    expect(issueCollabTokenMock).not.toHaveBeenCalled()
    expect(getCollabSessionDataMock).toHaveBeenCalledWith('user_1', 'note_1')
  })

  it('wraps missing-session errors on the collab session route before token creation', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await collabSessionHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1/session'),
    })
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(getCollabSessionDataMock).not.toHaveBeenCalled()
    expect(issueCollabTokenMock).not.toHaveBeenCalled()
  })

  it('returns a writable collab session with token, expiry, and normalized user payload', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-13T10:00:00.000Z'))
    getCollabSessionDataMock.mockResolvedValueOnce({
      ...baseCollab,
      locked: false,
    })
    issueCollabTokenMock.mockReturnValueOnce('token_1')

    const response = await collabSessionHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1/session'),
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(issueCollabTokenMock).toHaveBeenCalledWith({
      access: 'write',
      noteId: 'note_resolved',
      room: 'note:note_resolved',
      userId: 'user_1',
    })
    expect(body).toEqual({
      endpoint: 'ws://127.0.0.1:1234',
      expiresAt: '2026-06-13T10:01:00.000Z',
      initialContent: '# Hello',
      initialState: 'state_1',
      locked: false,
      room: 'note:note_resolved',
      token: 'token_1',
      user: {
        email: 'user@example.com',
        handle: 'user-handle',
        id: 'user_1',
        image: 'https://example.com/avatar.png',
        kind: 'user',
        name: 'User One',
      },
    })
  })

  it('wraps collab session service ApiErrors with request ids', async () => {
    getCollabSessionDataMock.mockRejectedValueOnce(new ApiError(404, 'Note not found'))

    const response = await collabSessionHandlers.GET({
      params: { noteId: 'note_1' },
      request: new Request('https://classy.test/api/collab/note_1/session'),
    })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Note not found',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('hides unexpected collab session errors behind the structured error response', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const error = new Error('collab exploded')
      getCollabSessionDataMock.mockRejectedValueOnce(error)

      const response = await collabSessionHandlers.GET({
        params: { noteId: 'note_1' },
        request: new Request('https://classy.test/api/collab/note_1/session'),
      })
      const body = await response.json()

      expect(response.status).toBe(500)
      expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
      expect(body).toEqual({
        code: 'internal_server_error',
        error: 'Internal server error',
        requestId: response.headers.get('X-Request-Id'),
      })
      expect(consoleError).toHaveBeenCalledWith('[api] request failed', {
        error,
        errorCode: 'internal_server_error',
        method: 'GET',
        path: '/api/collab/note_1/session',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })
})
