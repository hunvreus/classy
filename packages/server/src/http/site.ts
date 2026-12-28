import type { Hono } from 'hono'
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createApi } from './app'

export function startSite(sync?: Hono) {
  const app = createApi(sync)
  app.use('*', async (c, next) => {
    await next()
    if (c.res.headers.get('content-type')?.startsWith('text/html')) c.header('Cache-Control', 'no-store')
  })
  app.use('*', serveStatic({ root: '.output/public' }))
  app.get('*', (c) => {
    if (!c.req.header('Accept')?.includes('text/html')) return c.notFound()
    return c.html(readFileSync('.output/public/index.html', 'utf8'))
  })

  return serve({
    fetch: app.fetch,
    hostname: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 3000),
  })
}
