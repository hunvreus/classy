import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { collabHttp, getCollabHttpRoute } from '@/server/collab/http'

describe('collab http routing', () => {
  it('recognizes health routes with query strings', () => {
    expect(getCollabHttpRoute('GET', '/health')).toBe('health')
    expect(getCollabHttpRoute('HEAD', '/health')).toBe('health')
    expect(getCollabHttpRoute('GET', '/health?probe=1')).toBe('health')
  })

  it('recognizes internal routes by pathname', () => {
    expect(getCollabHttpRoute('GET', '/internal/metrics')).toBe('internal-metrics')
    expect(getCollabHttpRoute('POST', '/internal/checkpoint')).toBe('internal-checkpoint')
    expect(getCollabHttpRoute('POST', '/internal/invalidate')).toBe('internal-invalidate')
    expect(getCollabHttpRoute('POST', '/internal/refs')).toBe('internal-refs')
    expect(getCollabHttpRoute('POST', '/internal/state')).toBe('internal-state')
    expect(getCollabHttpRoute('POST', '/internal/presence')).toBe('internal-presence')
    expect(getCollabHttpRoute('POST', '/internal/presence/list')).toBe('internal-presence-list')
  })

  it('does not treat unknown paths as healthy', () => {
    expect(getCollabHttpRoute('GET', '/')).toBe('not-found')
    expect(getCollabHttpRoute('GET', 'http://[')).toBe('not-found')
    expect(getCollabHttpRoute('GET', '/healthz')).toBe('not-found')
    expect(getCollabHttpRoute('POST', '/health')).toBe('not-found')
  })
})

describe('internal collaboration requests', () => {
  const ops = {
    agents: vi.fn(async () => []),
    checkpoint: vi.fn(async () => {}),
    state: vi.fn(async () => ({ status: 'active' as const, content: 'latest' })),
    invalidate: vi.fn(() => 2),
    rewrite: vi.fn(async () => 'applied' as const),
    presence: vi.fn(async () => ({ status: 'applied' as const })),
    metrics: () => ({ activeDocs: 1, connections: 2, agentPresence: 0 }),
  }
  const server = createServer(collabHttp(ops))
  let origin: string
  beforeAll(async () => {
    vi.stubEnv('COLLAB_INTERNAL_SECRET', 'test-internal')
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    origin = 'http://127.0.0.1:' + address.port
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const post = (path: string, data: unknown) => fetch(origin + '/internal/' + path, {
    method: 'POST', headers: { 'X-Collab-Internal-Secret': 'test-internal' }, body: JSON.stringify(data),
  })

  it('exposes health checks and authenticates internal requests before dispatch', async () => {
    const head = await fetch(origin + '/health', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await fetch(origin + '/internal/metrics')).status).toBe(401)
    expect((await fetch(origin + '/internal/state', { method: 'POST' })).status).toBe(401)
    expect(ops.state).not.toHaveBeenCalled()
    expect(await (await post('state', { noteId: 'one' })).json()).toEqual({ status: 'active', content: 'latest' })
    await post('state', { noteId: 'one', includeState: true })
    expect(ops.state).toHaveBeenLastCalledWith('one', true)
  })

  it('never broadens a malformed invalidation or reports a partial checkpoint as successful', async () => {
    for (const input of [{}, { noteIds: [] }, { userIds: [null] }]) {
      expect((await post('invalidate', input)).status).toBe(400)
    }
    expect(ops.invalidate).not.toHaveBeenCalled()
    expect(await (await post('invalidate', { userIds: ['a'] })).json()).toEqual({ ok: true, closed: 2 })
    const input = { workspaceId: 'w', noteIds: ['one'] }
    expect((await post('checkpoint', { ...input, noteIds: ['one', 2] })).status).toBe(400)
    expect(ops.checkpoint).not.toHaveBeenCalled()
    expect((await post('checkpoint', input)).status).toBe(204)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      ops.checkpoint.mockRejectedValueOnce(new Error('Storage failed'))
      expect((await post('checkpoint', input)).status).toBe(503)
    } finally {
      log.mockRestore()
    }
  })

  it('rejects malformed edits before they reach the room and keeps valid attribution', async () => {
    const edit = {
      actor: { kind: 'user', desktop: true, userId: 'a' }, noteId: 'one', expectedContent: 'One',
      replacements: [{ from: 0, to: 3, oldText: 'One', newText: 'Two' }],
    }
    expect((await post('refs', { ...edit, expectedContent: {} })).status).toBe(400)
    expect(ops.rewrite).not.toHaveBeenCalled()
    expect(await (await post('refs', edit)).json()).toEqual({ status: 'applied' })
    expect(ops.rewrite).toHaveBeenCalledWith(edit)
  })
})
