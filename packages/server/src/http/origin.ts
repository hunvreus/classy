import type { MiddlewareHandler } from 'hono'

export function normalizeOrigin(value: string | undefined) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  } catch {
    return null
  }
}

export const checkOrigin: MiddlewareHandler = async (c, next) => {
  const req = c.req
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.header('Cookie')) {
    const expected = normalizeOrigin(process.env.BETTER_AUTH_URL || req.url)
    const source = req.header('Origin') || normalizeOrigin(req.header('Referer'))
    if (!expected || source !== expected || req.header('Sec-Fetch-Site') === 'cross-site') {
      return c.json({ error: 'Invalid request origin' }, 403)
    }
  }
  await next()
}
