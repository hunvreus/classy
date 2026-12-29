import { ZodError, type z } from 'zod'

import { getAuth } from '@/lib/auth'
import { ApiError } from '@/server/api-error'
import { assertUserActive } from '@/server/admin/service'
import { agentRequestScope } from '@/server/agents/request-actor'
export { ApiError } from '@/server/api-error'

export function assertExpectedAccount(headers: Headers, userId: string) {
  const expected = headers.get('X-Classy-Account')
  if (expected && expected !== userId) throw new ApiError(403, 'Account changed', undefined, 'account_changed')
}

export async function activeSession(headers: Headers) {
  // A joined, uncached lookup already read the user. Only an explicit null
  // confirms active status. Missing fields and suspensions still go through
  // the database check, which also revokes any remaining sessions.
  const session = await getAuth().api.getSession({ headers, query: { disableCookieCache: true } })
  if (!session) return null
  assertExpectedAccount(headers, session.user.id)
  if (session.user.suspendedAt !== null) await assertUserActive(session.user.id)
  return session
}

export async function requireSession(headers: Headers) {
  if (headers.has('authorization')) throw new ApiError(403, 'A browser session is required')
  const session = await activeSession(headers)
  if (!session) throw new ApiError(401, 'Unauthorized')
  return session
}

async function readJsonBody(request: Request) {
  if (!request.body) {
    return {}
  }

  return request.json().catch(() => {
    throw new ApiError(400, 'Invalid JSON body')
  })
}

export async function parseJsonBody<T>(request: Request, schema: z.ZodType<T>) {
  return schema.parse(await readJsonBody(request))
}

export function json(data: unknown, init?: ResponseInit) {
  return Response.json(data, init)
}

export function noContent() {
  return new Response(null, { status: 204 })
}

type ApiHandlerContext = {
  request: Request
}

export type ApiParamsContext<TParams extends Record<string, string>> = {
  params: TParams
  request: Request
}

type ApiHandler<TContext extends ApiHandlerContext> = (
  context: TContext & { requestId: string },
) => Response | Promise<Response>

type ApiErrorOptions = {
  logger?: Pick<typeof console, 'error'>
  request?: Request
  requestId?: string
}

export function withApiHandler<TContext extends ApiHandlerContext>(handler: ApiHandler<TContext>) {
  return async (context: TContext) => {
    const requestId = createRequestId()
    return agentRequestScope.run({}, async () => {
      let response: Response
      try {
        response = withRequestIdHeader(await handler({ ...context, requestId }), requestId)
      } catch (error) {
        response = handleApiError(error, { request: context.request, requestId })
      }
      const actor = agentRequestScope.getStore()?.actor
      if (actor) {
        try {
          const { auditAgentRequest } = await import('@/server/agents/audit')
          await auditAgentRequest(actor, context.request, requestId, response.status)
        } catch (error) {
          console.error('Unable to record agent request audit.', { error, requestId })
        }
      }
      return response
    })
  }
}

export function handleApiError(error: unknown, options: ApiErrorOptions = {}) {
  if (error instanceof ApiError) {
    return json(
      {
        error: error.message,
        code: error.code ?? statusCode(error.status),
        ...(options.requestId ? { requestId: options.requestId } : {}),
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      { headers: responseHeaders(error.headers, options.requestId), status: error.status },
    )
  }

  if (error instanceof ZodError) {
    return json(
      {
        error: 'Invalid request body',
        code: 'bad_request',
        ...(options.requestId ? { requestId: options.requestId } : {}),
        issues: error.issues,
      },
      { headers: responseHeaders(undefined, options.requestId), status: 400 },
    )
  }

  const code = 'internal_server_error'
  const logger = options.logger ?? console
  logger.error('[api] request failed', {
    error,
    errorCode: code,
    method: options.request?.method ?? null,
    path: options.request ? new URL(options.request.url).pathname : null,
    requestId: options.requestId ?? null,
    status: 500,
  })
  return json(
    {
      error: 'Internal server error',
      code,
      ...(options.requestId ? { requestId: options.requestId } : {}),
    },
    { headers: responseHeaders(undefined, options.requestId), status: 500 },
  )
}

function statusCode(status: number) {
  if (status === 400) return 'bad_request'
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 408) return 'request_timeout'
  if (status === 413) return 'payload_too_large'
  if (status === 422) return 'unprocessable_entity'
  if (status === 429) return 'rate_limited'
  if (status === 500) return 'internal_server_error'
  if (status === 501) return 'not_implemented'
  if (status === 502) return 'bad_gateway'
  if (status === 503) return 'unavailable'
  if (status === 504) return 'gateway_timeout'
  return 'error'
}

function createRequestId() {
  return `req_${crypto.randomUUID().replaceAll('-', '')}`
}

function withRequestIdHeader(response: Response, requestId: string) {
  try {
    response.headers.set('X-Request-Id', requestId)
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error
    }
    // Some Response instances expose immutable headers. Preserve the successful response.
  }
  return response
}

function responseHeaders(headers: HeadersInit | undefined, requestId: string | undefined) {
  const next = new Headers(headers)
  if (requestId) {
    next.set('X-Request-Id', requestId)
  }
  return next
}
