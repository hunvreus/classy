import { connections } from './connections'
import { checkOrigin } from '@/server/http/origin'
import { Hono } from 'hono'
import { deployment } from '@/server/deployment'
import { endpoints } from './endpoints'
import { navigation } from './navigation'

export function createApi(sync?: Hono) {
  const app = new Hono({ strict: false })
  app.use('/api/*', checkOrigin)
  app.use('/api/*', async (c, next) => {
    await next()
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'private, no-store')
  })
  app.route("/", connections())
  if (sync) app.route('/api/sync', sync)
  deployment.register?.(app)
  for (const endpoint of navigation) endpoint.register(app)
  for (const endpoint of endpoints) endpoint.register(app)
  app.all('/api/*', c => c.json({ error: 'Not found' }, 404))
  return app
}
