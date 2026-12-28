import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const origin = 'https://classy.test'
const file = '/api/workspaces/space/files/image/content'
const source = readFileSync('scripts/service-worker.js', 'utf8')

function worker() {
  const handlers = {}
  const cache = { match: vi.fn(), delete: vi.fn() }
  const open = vi.fn().mockResolvedValue(cache)
  const fetch = vi.fn()
  runInNewContext(source, {
    BUILD_ID: 'test', PRECACHE: ['/editor.js'], URL, Response, fetch, caches: { open },
    self: { location: { origin }, addEventListener(name, listener) { handlers[name] = listener } },
  })
  const request = path => new Promise(resolve => {
    handlers.fetch({ request: new Request(origin + path), respondWith: resolve })
  })
  return { cache, fetch, open, request }
}

it.each([401, 403, 404])('returns the server denial even if evicting a stale offline copy fails (%s)', async status => {
  const { cache, fetch, request } = worker()
  fetch.mockResolvedValue(new Response(null, { status }))
  cache.delete.mockRejectedValue(new Error('Unavailable'))
  cache.match.mockResolvedValue(new Response('stale'))
  expect((await request(file)).status).toBe(status)
  expect(cache.match).not.toHaveBeenCalled()
})

it.each([file, '/editor.js'])('serves online content when browser storage is unavailable (%s)', async path => {
  const { open, fetch, request } = worker()
  open.mockRejectedValue(new Error('Unavailable'))
  fetch.mockResolvedValue(new Response('online'))
  expect(await (await request(path)).text()).toBe('online')
})

it('uses the saved copy when the network is offline', async () => {
  const { cache, fetch, request } = worker()
  fetch.mockRejectedValue(new TypeError('Offline'))
  cache.match.mockResolvedValue(new Response('saved'))
  expect(await (await request(file)).text()).toBe('saved')
})
