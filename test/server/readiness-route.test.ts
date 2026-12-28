import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readAppReadiness } from '@/server/health'
import { endpoint as Route } from '@/server/http/routes/ready'

vi.mock('@/server/health', () => ({
  readAppReadiness: vi.fn(),
}))

const readAppReadinessMock = vi.mocked(readAppReadiness)
type ReadinessHandler = (context: { request: Request }) => Promise<Response>
const readinessHandlers = Route.handlers as { GET: ReadinessHandler; HEAD: ReadinessHandler }

describe('readiness route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    delete process.env.READINESS_TOKEN
    readAppReadinessMock.mockResolvedValue({
      body: {
        checks: [{ name: 'db', ok: true }],
        ok: true,
        service: 'app',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 200,
    })
  })

  it('returns readiness with a request id', async () => {
    const response = await readinessHandlers.GET({
      request: new Request('https://classy.test/api/ready'),
    })

    await expect(response.json()).resolves.toEqual({
      checks: [{ name: 'db', ok: true }],
      ok: true,
      service: 'app',
      time: '2026-06-16T08:00:00.000Z',
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  })

  it('requires the readiness token when configured', async () => {
    process.env.READINESS_TOKEN = 'probe-secret'

    const response = await readinessHandlers.GET({
      request: new Request('https://classy.test/api/ready'),
    })

    await expect(response.json()).resolves.toMatchObject({
      code: 'unauthorized',
      error: 'Unauthorized',
    })
    expect(response.status).toBe(401)
    expect(readAppReadinessMock).not.toHaveBeenCalled()
  })

  it('supports protected HEAD probes without a response body', async () => {
    process.env.READINESS_TOKEN = 'probe-secret'

    const response = await readinessHandlers.HEAD({
      request: new Request('https://classy.test/api/ready', {
        headers: {
          'X-Readiness-Token': 'probe-secret',
        },
        method: 'HEAD',
      }),
    })

    await expect(response.text()).resolves.toBe('')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  })
})
