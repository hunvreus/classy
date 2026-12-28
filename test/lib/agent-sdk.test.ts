import { describe, it, expect, vi, afterEach } from 'vitest'
import { createClassyClient } from '@classy/agent'

const local = { origin: 'http://127.0.0.1:3210', token: 'clsy_agt_test', workspaceId: 'workspace' }
describe('Classy agent client', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('only sends credentials to an explicit secure or loopback origin', () => {
    for (const origin of ['http://example.org', 'https://user@example.org', 'https://example.org/path']) {
      expect(() => createClassyClient({ ...local, origin })).toThrow()
    }
    expect(() => createClassyClient({ ...local, token: 'clsy_sync_device' })).toThrow()
  })

  it('keeps search terms in the query and applies the workspace scope', async () => {
    const request = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ results: [] }))
    vi.stubGlobal('fetch', request)
    await createClassyClient(local).search('hello &workspaceId=another')
    const [url, init] = request.mock.calls[0]
    expect(url.searchParams.get('q')).toBe('hello &workspaceId=another')
    expect(url.searchParams.has('workspaceId')).toBe(false)
    expect(new Headers(init.headers).get('X-Workspace-Id')).toBe('workspace')
    expect(init.redirect).toBe('error')
  })

  it('keeps API error details without forwarding the raw error response', async () => {
    const client = createClassyClient(local)
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 'anchor_not_found', error: 'Anchor not found', details: ['private'] }, { status: 404 }))
      .mockResolvedValueOnce(new Response('upstream error details', { status: 502 }))
    vi.stubGlobal('fetch', request)
    await expect(client.comment('note', 'base', 'quote', 'reply')).rejects.toMatchObject({
      status: 404, code: 'anchor_not_found', message: 'Classy request failed (HTTP 404, anchor_not_found). Anchor not found',
    })
    await expect(client.me()).rejects.toMatchObject({ status: 502, message: 'Classy request failed (HTTP 502).' })
  })

  it('never retries stale edits', async () => {
    const request = vi.fn(async () => Response.json({}, { status: 409 }))
    vi.stubGlobal('fetch', request)
    await expect(createClassyClient(local).replace('note', 'stale', 'a', 'b')).rejects.toMatchObject({ status: 409 })
    expect(request).toHaveBeenCalledTimes(1)
  })
})
