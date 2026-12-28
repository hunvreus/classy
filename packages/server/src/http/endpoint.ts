import type { Context, Hono } from 'hono'

type ParamNames<Path extends string> = Path extends `${string}:${infer Key}/${infer Rest}`
  ? Key | ParamNames<Rest>
  : Path extends `${string}:${infer Key}` ? Key : never

type Method = 'GET' | 'HEAD' | 'PATCH' | 'POST' | 'DELETE' | 'PUT'
type Handler<Path extends string> = (input: {
  request: Request
  params: Record<ParamNames<Path>, string>
}) => Response | Promise<Response>

export function defineEndpoint<const Path extends string>(
  path: Path,
  handlers: Partial<Record<Method, Handler<Path>>>,
) {
  return {
    path,
    handlers,
    register(app: Hono) {
      app.all(path, (c: Context) => {
        const request = c.req.raw
        const method = request.method
        const handler = Object.hasOwn(handlers, method) ? handlers[method as Method] : undefined
        if (!handler) return c.body(null, 405, { Allow: Object.keys(handlers).join(', ') })
        const params: Record<string, string> = c.req.param()
        return handler({ request, params })
      })
    },
  }
}
