// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import { loadCollabSession } from '@/lib/collab/api'
import { watchConnection } from '@/lib/collab/connection'
import { HttpError } from '@/lib/http'

vi.mock(import('@/lib/collab/api'), async original => ({ ...await original(), loadCollabSession: vi.fn() }))
const load = vi.mocked(loadCollabSession)
const status = vi.fn()
const lock = vi.fn()
let provider: WebsocketProvider
let stop: () => void
const session = {
  initialState: '', initialContent: '', endpoint: '', room: '', locked: false as const,
  token: 'next', expiresAt: '2030-01-01T00:01:00Z',
  user: { id: 'author', image: null, email: null, name: null, handle: null, kind: 'user' as const },
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
  provider = new WebsocketProvider('ws://test.invalid', 'note', new Y.Doc(), {
    connect: false, disableBc: true, params: { token: 'original' },
  })
  provider.shouldConnect = true
  stop = watchConnection(provider, { noteId: 'note', userId: 'author', lock, status, expiresAt: session.expiresAt })
})

afterEach(() => {
  stop()
  provider.destroy()
  provider.doc.destroy()
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('ends the old binding immediately when the server rejects a checkpoint', async () => {
  provider.emit('connection-close', [new CloseEvent('close', { code: 4001, reason: 'Access changed' }), provider])
  expect(lock).toHaveBeenCalledWith('access')
  expect(provider.shouldConnect).toBe(false)
  provider.emit('status', [{ status: 'disconnected' }])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(status).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
})

it.each([401, 403, 404])('stops refreshing a denied collaboration session (%s)', async code => {
  load.mockRejectedValue(new HttpError(code, 'denied'))
  provider.emit('status', [{ status: 'disconnected' }])
  await vi.advanceTimersByTimeAsync(500)
  expect(provider.shouldConnect).toBe(false)
  expect(lock).toHaveBeenCalledWith(code === 401 ? 'login' : 'denied')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledOnce()
})

it('requests sign-in for a changed account even when the server responds with 403', async () => {
  load.mockRejectedValueOnce(new HttpError(403, 'Account changed', { code: 'account_changed' }))
  provider.emit('status', [{ status: 'disconnected' }])
  await vi.advanceTimersByTimeAsync(500)
  expect(provider.shouldConnect).toBe(false)
  expect(lock).toHaveBeenCalledExactlyOnceWith('login')
})

it('renews a transiently unavailable session without detaching the document', async () => {
  load.mockRejectedValueOnce(new HttpError(503, 'busy')).mockResolvedValueOnce(session)
  provider.emit('status', [{ status: 'disconnected' }])
  await vi.advanceTimersByTimeAsync(1500)
  expect(status).toHaveBeenCalledWith('offline')
  expect(provider.params.token).toBe('next')
  expect(provider.shouldConnect).toBe(true)
  expect(lock).not.toHaveBeenCalled()
})

it('ignores a late response after switching notes', async () => {
  load.mockResolvedValue(session)
  vi.advanceTimersByTime(45_000)
  expect(load).toHaveBeenCalledOnce()
  stop()
  await vi.advanceTimersByTimeAsync(1)
  expect(provider.params.token).toBe('original')
})
