import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const requests = []
let worker

// Intercept at the network boundary so workerd still implements DNS, HTTP and redirects.
function outbound(request) {
  const url = new URL(request.url)
  if (url.hostname === 'cloudflare-dns.com') {
    const name = url.searchParams.get('name')
    const data = name === 'private.example' ? '10.0.0.1' : '93.184.216.34'
    const type = url.searchParams.get('type') === 'A' ? 1 : 28
    const answer = type === 1 ? [{ name, type, TTL: 60, data }] : []
    return Response.json({ Status: 0, Question: [{ name, type }], Answer: answer })
  }

  requests.push([url.href, request.headers.get('user-agent')])
  if (url.hostname !== 'blog.example' && url.hostname !== 'cdn.example') {
    return new Response('Unexpected destination', { status: 403 })
  }
  if (url.pathname === '/start') return Response.redirect('https://cdn.example/page?q=1')
  if (url.pathname === '/blocked') return Response.redirect('https://private.example/')
  if (url.pathname === '/large') return new Response('x'.repeat(1024 * 1024 + 1))
  if (url.pathname === '/missing') return new Response(null, { status: 404 })
  if (url.pathname === '/image') return new Response('png', { headers: { 'Content-Type': 'image/png' } })
  return new Response(`<title>Reader&#39;s blog</title><meta name="description" content="Today's news &amp; notes">`)
}

beforeAll(async () => {
  const config = JSON.parse(readFileSync('apps/worker/wrangler.app.jsonc', 'utf8'))
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    tsconfig: 'tsconfig.worker.json',
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { getImagePreview, getLinkPreview } from '@/server/preview/service'
        export default {
          async fetch(request) {
            const load = new URL(request.url).pathname === '/image' ? getImagePreview : getLinkPreview
            try {
              return Response.json(await load(request.url))
            } catch (error) {
              return new Response(error.message, { status: error.status || 500 })
            }
          }
        }`,
    },
  })
  worker = new Miniflare({
    cf: false,
    workers: [{
      config: {
        name: 'preview',
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        manifest: {
          mainModule: 'preview.mjs',
          modules: { 'preview.mjs': { type: 'esm', contents: outputFiles[0].text } },
        },
      },
      dev: { outboundService: { type: 'fetcher', handler: outbound } },
    }],
  })
  await worker.ready
})

afterAll(async () => { await worker?.dispose() })
beforeEach(() => { requests.length = 0 })

it('uses hostnames for external links and follows public redirects', async () => {
  const response = await worker.dispatchFetch('https://blog.example/start')
  expect(requests).toEqual([
    ['https://blog.example/start', 'classy-link-preview'],
    ['https://cdn.example/page?q=1', 'classy-link-preview'],
  ])
  expect(await response.json()).toMatchObject({
    url: 'https://cdn.example/page?q=1',
    title: "Reader's blog",
    description: "Today's news & notes",
  })
})

it('checks a redirect before contacting the new host', async () => {
  const response = await worker.dispatchFetch('https://blog.example/blocked')
  expect(response.status).toBe(400)
  expect(requests).toEqual([['https://blog.example/blocked', 'classy-link-preview']])
})

it('rejects oversized pages in the Worker', async () => {
  const response = await worker.dispatchFetch('https://blog.example/large')
  expect(await response.text()).toBe('Preview upstream response too large')
})

it('distinguishes missing pages from a failed preview request', async () => {
  const response = await worker.dispatchFetch('https://blog.example/missing')
  expect(response.status).toBe(404)
})

it('uses the same hostname handling for image metadata', async () => {
  const response = await worker.dispatchFetch('https://blog.example/image')
  expect(requests).toEqual([['https://blog.example/image', 'classy-image-preview']])
  expect(await response.json()).toMatchObject({ format: 'PNG', contentType: 'image/png' })
})
