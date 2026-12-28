import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readAppHealth } from '@/server/health'
import { endpoint as Route } from '@/server/http/routes/health'

vi.mock('@/server/health', () => ({
  readAppHealth: vi.fn(),
}))

const readAppHealthMock = vi.mocked(readAppHealth)
type HealthHandler = (context: { request: Request }) => Promise<Response>
const healthHandlers = Route.handlers as { GET: HealthHandler; HEAD: HealthHandler }

describe('health route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    readAppHealthMock.mockReturnValue({
      body: {
        ok: true,
        service: 'app',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 200,
    })
  })

  it('returns app health with a request id', async () => {
    const response = await healthHandlers.GET({
      request: new Request('https://classy.test/api/health'),
    })

    await expect(response.json()).resolves.toEqual({
      ok: true,
      service: 'app',
      time: '2026-06-16T08:00:00.000Z',
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  })

  it('supports HEAD health probes without a response body', async () => {
    const response = await healthHandlers.HEAD({
      request: new Request('https://classy.test/api/health', { method: 'HEAD' }),
    })

    await expect(response.text()).resolves.toBe('')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  })
})
