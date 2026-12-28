import { describe, expect, it } from 'vitest'

import { readAppHealth, readAppReadiness } from '@/server/health'

const now = new Date('2026-06-16T08:00:00.000Z')

describe('app health', () => {
  it('returns process liveness without dependency checks', () => {
    const health = readAppHealth(now)

    expect(health).toEqual({
      body: {
        ok: true,
        service: 'app',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 200,
    })
  })

  it('returns readiness when dependencies pass', async () => {
    const readiness = await readAppReadiness({
      collabUrl: null,
      now,
      query: async () => ({ rows: [{ one: 1 }] }),
    })

    expect(readiness).toEqual({
      body: {
        checks: [
          {
            name: 'db',
            ok: true,
          },
        ],
        ok: true,
        service: 'app',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 200,
    })
  })

  it('returns unavailable readiness when a dependency fails', async () => {
    const readiness = await readAppReadiness({
      collabUrl: 'http://collab:1234',
      fetch: async () => new Response(null, { status: 503 }),
      now,
      query: async () => {
        throw new Error('database unavailable')
      },
    })

    expect(readiness).toEqual({
      body: {
        checks: [
          {
            error: 'database unavailable',
            name: 'db',
            ok: false,
          },
          {
            error: 'HTTP 503',
            name: 'collab',
            ok: false,
          },
        ],
        ok: false,
        service: 'app',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 503,
    })
  })
})
