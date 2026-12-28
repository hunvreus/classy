import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { ApiError, assertExpectedAccount, handleApiError, json, withApiHandler } from '@/server/api'

describe('api error responses', () => {
  it('distinguishes an account switch from losing access to one resource', () => {
    const headers = new Headers({ 'X-Classy-Account': 'alice' })
    expect(() => assertExpectedAccount(new Headers(), 'alice')).not.toThrow()
    expect(() => assertExpectedAccount(headers, 'alice')).not.toThrow()
    expect(() => assertExpectedAccount(headers, 'bob')).toThrow(expect.objectContaining({ status: 403, code: 'account_changed' }))
  })

  it('serializes ApiError code, details, status, and headers', async () => {
    const response = handleApiError(
      new ApiError(
        429,
        'Slow down',
        { 'Retry-After': '30' },
        'rate_limited',
        { limit: 10 },
      ),
      { requestId: 'req_test' },
    )

    await expect(response.json()).resolves.toEqual({
      code: 'rate_limited',
      details: { limit: 10 },
      error: 'Slow down',
      requestId: 'req_test',
    })
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('30')
    expect(response.headers.get('X-Request-Id')).toBe('req_test')
  })

  it('maps ApiError status to a default code', async () => {
    const response = handleApiError(new ApiError(404, 'Missing'))

    await expect(response.json()).resolves.toEqual({
      code: 'not_found',
      error: 'Missing',
    })
    expect(response.status).toBe(404)
  })

  it('maps reliability statuses to stable default codes', async () => {
    const statuses = [
      [408, 'request_timeout'],
      [413, 'payload_too_large'],
      [422, 'unprocessable_entity'],
      [500, 'internal_server_error'],
      [501, 'not_implemented'],
      [502, 'bad_gateway'],
      [503, 'unavailable'],
      [504, 'gateway_timeout'],
    ] as const

    for (const [status, code] of statuses) {
      const response = handleApiError(new ApiError(status, 'Expected failure'))
      await expect(response.json()).resolves.toEqual({
        code,
        error: 'Expected failure',
      })
      expect(response.status).toBe(status)
    }
  })

  it('does not log expected ApiErrors', () => {
    const logger = { error: vi.fn() }

    handleApiError(new ApiError(501, 'Suggestions are not implemented yet'), { logger })

    expect(logger.error).not.toHaveBeenCalled()
  })

  it('serializes Zod issues as the current validation shape', async () => {
    const result = z.object({ name: z.string() }).safeParse({ name: 1 })
    expect(result.success).toBe(false)

    const response = handleApiError(result.error)
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
    })
    expect(body.issues).toHaveLength(1)
  })

  it('hides unknown errors and logs them', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const error = new Error('Database exploded')
      const request = new Request('https://classy.test/api/example', { method: 'POST' })
      const response = handleApiError(error, { request, requestId: 'req_error' })

      await expect(response.json()).resolves.toEqual({
        code: 'internal_server_error',
        error: 'Internal server error',
        requestId: 'req_error',
      })
      expect(response.status).toBe(500)
      expect(response.headers.get('X-Request-Id')).toBe('req_error')
      expect(consoleError).toHaveBeenCalledWith('[api] request failed', {
        error,
        errorCode: 'internal_server_error',
        method: 'POST',
        path: '/api/example',
        requestId: 'req_error',
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })

  it('adds request ids to successful wrapped responses', async () => {
    const handler = withApiHandler(async () => json({ ok: true }))
    const response = await handler({ request: new Request('https://classy.test/api/example') })
    const body = await response.json()

    expect(body).toEqual({ ok: true })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  })

  it('adds request ids to successful wrapped stream responses', async () => {
    const handler = withApiHandler(async () => {
      const encoder = new TextEncoder()
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(': connected\n\n'))
            controller.close()
          },
        }),
        {
          headers: {
            'Content-Type': 'text/event-stream',
          },
        },
      )
    })

    const response = await handler({ request: new Request('https://classy.test/api/events') })

    expect(response.headers.get('Content-Type')).toBe('text/event-stream')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    await expect(response.text()).resolves.toBe(': connected\n\n')
  })

  it('preserves successful responses when request id headers cannot be attached', async () => {
    const handler = withApiHandler(async () => {
      const response = json({ ok: true })
      vi.spyOn(response.headers, 'set').mockImplementation(() => {
        throw new TypeError('immutable headers')
      })
      return response
    })

    const response = await handler({ request: new Request('https://classy.test/api/example') })

    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Request-Id')).toBeNull()
  })

  it('does not hide unexpected request id header failures', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const error = new RangeError('unexpected header failure')
      const handler = withApiHandler(async () => {
        const response = json({ ok: true })
        vi.spyOn(response.headers, 'set').mockImplementation(() => {
          throw error
        })
        return response
      })

      const response = await handler({ request: new Request('https://classy.test/api/example') })

      await expect(response.json()).resolves.toMatchObject({
        code: 'internal_server_error',
        error: 'Internal server error',
      })
      expect(response.status).toBe(500)
      expect(consoleError).toHaveBeenCalledWith('[api] request failed', expect.objectContaining({ error }))
    } finally {
      consoleError.mockRestore()
    }
  })

  it('adds matching request ids to wrapped error responses', async () => {
    const handler = withApiHandler(async () => {
      throw new ApiError(403, 'Forbidden')
    })
    const response = await handler({ request: new Request('https://classy.test/api/example') })
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body.requestId).toBe(response.headers.get('X-Request-Id'))
  })
})
