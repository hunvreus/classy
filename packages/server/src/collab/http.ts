import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { readCollabHealth, readCollabMetrics, type CollabMetricsInput } from './health'
import { checkpoint, invalidate, note, presence, rewrite, stateRequest, type CollabHooks, type CollabInvalidationPayload } from './protocol'

type CollabHttpRoute =
  | 'health'
  | 'internal-checkpoint'
  | 'internal-invalidate'
  | 'internal-metrics'
  | 'internal-presence'
  | 'internal-presence-list'
  | 'internal-refs'
  | 'internal-state'
  | 'not-found'

const routes = new Map<string, CollabHttpRoute>([
  ['GET /health', 'health'],
  ['HEAD /health', 'health'],
  ['GET /internal/metrics', 'internal-metrics'],
  ['POST /internal/checkpoint', 'internal-checkpoint'],
  ['POST /internal/invalidate', 'internal-invalidate'],
  ['POST /internal/refs', 'internal-refs'],
  ['POST /internal/state', 'internal-state'],
  ['POST /internal/presence', 'internal-presence'],
  ['POST /internal/presence/list', 'internal-presence-list'],
])

export function getCollabHttpRoute(method: string | undefined, requestUrl: string | undefined): CollabHttpRoute {
  const url = URL.parse(requestUrl ?? '/', 'http://localhost')
  if (!url) return 'not-found'
  return routes.get(method + ' ' + url.pathname) ?? 'not-found'
}

type Operations = Omit<CollabHooks, 'invalidate'> & {
  invalidate: (input: CollabInvalidationPayload) => number
  metrics: () => CollabMetricsInput
}

function authorized(request: IncomingMessage) {
  const expected = process.env.COLLAB_INTERNAL_SECRET
  const received = request.headers['x-collab-internal-secret']
  if (!expected || typeof received !== 'string') return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 5_000_000) {
      request.resume()
      throw new Error('Request body too large')
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function collabHttp(ops: Operations) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    function send(status: number, body?: unknown) {
      const data = body === undefined || request.method === 'HEAD' ? undefined : JSON.stringify(body)
      response.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' })
      response.end(data)
    }

    const route = getCollabHttpRoute(request.method, request.url)
    if (route === 'not-found') return send(404, { error: 'Not found', ok: false })
    if (route === 'health') {
      const health = readCollabHealth({})
      return send(health.status, health.body)
    }
    if (!authorized(request)) return send(401, { ok: false, error: 'Unauthorized' })
    if (route === 'internal-metrics') return send(200, readCollabMetrics(ops.metrics()))

    const body = await readBody(request).catch(() => null)
    try {
      switch (route) {
        case 'internal-checkpoint':
          await ops.checkpoint(checkpoint.parse(body))
          return send(204)
        case 'internal-invalidate':
          return send(200, { ok: true, closed: ops.invalidate(invalidate.parse(body)) })
        case 'internal-refs':
          return send(200, { status: await ops.rewrite(rewrite.parse(body)) })
        case 'internal-state': {
          const { noteId, includeState } = stateRequest.parse(body)
          return send(200, await ops.state(noteId, includeState))
        }
        case 'internal-presence':
          return send(200, await ops.presence(presence.parse(body)))
        case 'internal-presence-list':
          return send(200, { presence: await ops.agents(note.parse(body).noteId) })
      }
    } catch (error) {
      // Failed checkpoints and rewrites must not look like an inactive room.
      if (error instanceof z.ZodError) return send(400, { ok: false })
      console.error('[collab-ws] internal operation failed', { route, error })
      return send(503, { ok: false })
    }
  }
}
