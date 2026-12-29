import { cached, forgetDenied, remember } from './offline/cache'
import { accountId } from './offline/storage'

export class HttpError extends Error {
  status: number
  code?: string
  details?: unknown
  issues?: unknown
  requestId?: string

  constructor(status: number, message: string, options: {
    cause?: unknown
    code?: string
    details?: unknown
    issues?: unknown
    requestId?: string
  } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'HttpError'
    this.status = status
    this.code = options.code
    this.details = options.details
    this.issues = options.issues
    this.requestId = options.requestId
  }
}

export type HttpErrorDisplay = {
  description: string
  requestId?: string
  retryable: boolean
  title: string
}

export async function fetchJson<T>(input: string, init?: RequestInit, preload?: Promise<Response>) {
  const owner = accountId()
  const read = (init?.method ?? 'GET') === 'GET'
  let response: Response

  try {
    response = await (preload ?? fetch(input, init))
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }

    if (read && owner && owner === accountId()) {
      const copy = await cached(input).catch(() => undefined)
      if (copy !== undefined) return copy as T
    }
    throw new HttpError(503, 'Service unavailable', { cause, code: 'unavailable' })
  }

  if (!response.ok) {
    if (read && [401, 403, 404].includes(response.status) && owner === accountId()) {
      await forgetDenied(input, response.status).catch(() => undefined)
    }
    const error = await response.json().catch(() => null) as { error?: string | { message?: string }, code?: string, details?: unknown, issues?: unknown, requestId?: string } | null
    const fallback = errorMessageForStatus(response.status)
    const message = typeof error?.error === 'string'
      ? error.error
      : typeof error?.error?.message === 'string'
        ? error.error.message
        : fallback
    throw new HttpError(response.status, message, {
      code: typeof error?.code === 'string' ? error.code : errorCodeForStatus(response.status),
      details: error?.details,
      issues: error?.issues,
      requestId: response.headers.get('X-Request-Id') ?? (typeof error?.requestId === 'string' ? error.requestId : undefined),
    })
  }

  if (response.status === 204) {
    return undefined as T
  }

  const value = await response.json() as T
  if (read) await remember(input, value, owner).catch(() => undefined)
  return value
}

export function getHttpErrorDisplay(error: unknown): HttpErrorDisplay {
  if (error instanceof HttpError) {
    const mapped = displayForError(error)
    return {
      ...mapped,
      requestId: error.requestId,
    }
  }

  return {
    description: 'The request could not be completed. Try again, or check back later.',
    retryable: false,
    title: 'Something went wrong',
  }
}

function errorCodeForStatus(status: number) {
  if (status === 400) return 'bad_request'
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 408) return 'request_timeout'
  if (status === 409) return 'conflict'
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

function errorMessageForStatus(status: number) {
  if (status === 400) return 'Bad request'
  if (status === 401) return 'Sign in required'
  if (status === 403) return 'Access denied'
  if (status === 404) return 'Not found'
  if (status === 408) return 'Request timed out'
  if (status === 409) return 'Conflict'
  if (status === 413) return 'Payload too large'
  if (status === 422) return 'Unable to process request'
  if (status === 429) return 'Too many requests'
  if (status === 501) return 'Not implemented'
  if (status === 502 || status === 503 || status === 504) return 'Service unavailable'
  if (status >= 500) return 'Something went wrong'
  return `Request failed: ${status}`
}

export function isAbortError(error: unknown) {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
}

function displayForError(error: HttpError): Omit<HttpErrorDisplay, 'requestId'> {
  if (error.status === 401) {
    return { description: 'Sign in again to continue.', retryable: false, title: 'Sign in required' }
  }
  if (error.status === 403) {
    return { description: 'You do not have access to this resource.', retryable: false, title: 'Access denied' }
  }
  if (error.status === 404) {
    return { description: 'The requested resource was not found.', retryable: false, title: 'Not found' }
  }
  if (error.status === 409) {
    return { description: 'The resource changed before this request completed.', retryable: true, title: 'Conflict' }
  }
  if (error.status === 429) {
    return { description: 'Wait a moment before trying again.', retryable: true, title: 'Too many requests' }
  }
  if (error.code === 'unavailable' || error.status === 502 || error.status === 503 || error.status === 504) {
    return { description: 'The service is temporarily unavailable.', retryable: true, title: 'Service unavailable' }
  }
  if (error.status >= 500) {
    return { description: 'An unexpected server error occurred.', retryable: true, title: 'Something went wrong' }
  }
  return { description: 'The request could not be completed.', retryable: false, title: 'Request failed' }
}
