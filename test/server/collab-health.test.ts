import { describe, expect, it } from 'vitest'

import { readCollabHealth, readCollabMetrics } from '@/server/collab/health'

describe('collab health', () => {
  it('reports process-local collab liveness without metrics', () => {
    expect(
      readCollabHealth({
        now: new Date('2026-06-16T08:00:00.000Z'),
      }),
    ).toEqual({
      body: {
        ok: true,
        service: 'collab',
        time: '2026-06-16T08:00:00.000Z',
      },
      status: 200,
    })
  })

  it('reports process-local metrics for internal diagnostics', () => {
    expect(
      readCollabMetrics({
        activeDocs: 3,
        agentPresence: 2,
        connections: 5,
      }),
    ).toEqual({
      metrics: {
        activeDocs: 3,
        agentPresence: 2,
        connections: 5,
      },
      ok: true,
    })
  })
})
