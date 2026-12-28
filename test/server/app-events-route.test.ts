import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requireSession } from '@/server/api'
import { subscribeAccessInvalidations } from '@/server/events/access'
import { subscribeUserEvents } from '@/server/user/events'
import { subscribeWorkspaceEvents } from '@/server/workspace/events'
import { getWorkspaceMetadata } from '@/server/workspace/view'
import { endpoint as Route } from '@/server/http/routes/events'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/events/access', () => ({
  isAccessInvalidationForUser: vi.fn((event: { userIds?: string[] }, userId: string) =>
    !event.userIds || event.userIds.includes(userId),
  ),
  subscribeAccessInvalidations: vi.fn(),
}))

vi.mock('@/server/user/events', () => ({
  subscribeUserEvents: vi.fn(),
}))

vi.mock('@/server/workspace/events', () => ({
  subscribeWorkspaceEvents: vi.fn(),
}))

vi.mock('@/server/workspace/view', () => ({
  getWorkspaceMetadata: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const getWorkspaceMetadataMock = vi.mocked(getWorkspaceMetadata)
const subscribeAccessInvalidationsMock = vi.mocked(subscribeAccessInvalidations)
const subscribeUserEventsMock = vi.mocked(subscribeUserEvents)
const subscribeWorkspaceEventsMock = vi.mocked(subscribeWorkspaceEvents)

type EventsHandler = (context: { request: Request }) => Promise<Response>
const eventHandlers = Route.handlers as { GET: EventsHandler }
const getEvents = eventHandlers.GET

type WorkspaceListener = Parameters<typeof subscribeWorkspaceEvents>[1]
type UserListener = Parameters<typeof subscribeUserEvents>[1]

describe('app event stream route', () => {
  let userListener: UserListener | null
  let workspaceListener: WorkspaceListener | null
  let workspaceUnsubscribe: () => void
  let accessUnsubscribe: () => void
  let userUnsubscribe: () => void

  beforeEach(() => {
    vi.resetAllMocks()
    userListener = null
    workspaceListener = null
    workspaceUnsubscribe = vi.fn()
    accessUnsubscribe = vi.fn()
    userUnsubscribe = vi.fn()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
    getWorkspaceMetadataMock.mockResolvedValue({
      permissions: { membershipRole: 'member' },
    } as Awaited<ReturnType<typeof getWorkspaceMetadata>>)
    subscribeWorkspaceEventsMock.mockImplementation((_workspaceId, listener) => {
      workspaceListener = listener
      return workspaceUnsubscribe
    })
    subscribeAccessInvalidationsMock.mockReturnValue(accessUnsubscribe)
    subscribeUserEventsMock.mockImplementation((_userId, listener) => {
      userListener = listener
      return userUnsubscribe
    })
  })

  it('logs subscriber callback failures after the stream response starts and cleans up subscribers', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await getEvents({
        request: new Request('https://classy.test/api/events?workspaceId=workspace_1'),
      })
      expect(response.status).toBe(200)
      await expect(readNextChunk(response)).resolves.toBe(': connected\n\n')

      const cyclicEvent: Record<string, unknown> = {
        type: 'entries.invalidate',
        workspaceId: 'workspace_1',
      }
      cyclicEvent.self = cyclicEvent

      workspaceListener?.(cyclicEvent as Parameters<WorkspaceListener>[0])

      expect(consoleError).toHaveBeenCalledWith(
        '[app-events] stream failed',
        expect.objectContaining({
          error: expect.any(TypeError),
          phase: 'workspace_event',
          userId: 'user_1',
          workspaceId: 'workspace_1',
        }),
      )
      expect(workspaceUnsubscribe).toHaveBeenCalledTimes(1)
      expect(accessUnsubscribe).toHaveBeenCalledTimes(1)
      expect(userUnsubscribe).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })

  it('tells the client to invalidate the session before closing on suspension', async () => {
    const response = await getEvents({ request: new Request('https://classy.test/api/events') })
    userListener?.({ type: 'session.revoked', userId: 'user_1' })
    expect(await response.text()).toContain('event: session.revoked')
    expect(userUnsubscribe).toHaveBeenCalledOnce()
  })

  it('unsubscribes on cancellation and ignores late events', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await getEvents({
        request: new Request('https://classy.test/api/events?workspaceId=workspace_1'),
      })
      const reader = response.body?.getReader()
      expect(reader).toBeDefined()
      await reader?.read()
      await reader?.cancel()

      userListener?.({
        type: 'notifications.invalidate',
        userId: 'user_1',
      } as Parameters<UserListener>[0])

      expect(consoleError).not.toHaveBeenCalled()
      expect(workspaceUnsubscribe).toHaveBeenCalledTimes(1)
      expect(accessUnsubscribe).toHaveBeenCalledTimes(1)
      expect(userUnsubscribe).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })
})

async function readNextChunk(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) {
    throw new Error('Missing response body')
  }

  const result = await reader.read()
  return new TextDecoder().decode(result.value)
}
