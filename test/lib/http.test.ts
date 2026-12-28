import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchJson, getHttpErrorDisplay, HttpError } from '@/lib/http'

describe('fetchJson', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns JSON responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))

    await expect(fetchJson('/api/test')).resolves.toEqual({ ok: true })
  })

  it('returns undefined for no-content responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))

    await expect(fetchJson('/api/test')).resolves.toBeUndefined()
  })

  it('preserves structured API error fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json(
        {
          code: 'stale_base',
          details: { expected: 'v1' },
          error: 'Base token is stale',
        },
        { headers: { 'X-Request-Id': 'req_header' }, status: 409 },
      ),
    ))

    await expect(fetchJson('/api/test')).rejects.toMatchObject({
      code: 'stale_base',
      details: { expected: 'v1' },
      message: 'Base token is stale',
      requestId: 'req_header',
      status: 409,
    })
  })

  it('preserves validation issues from current API errors', async () => {
    const issues = [{ code: 'invalid_type', path: ['name'], message: 'Invalid input' }]
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json(
        {
          code: 'bad_request',
          error: 'Invalid request body',
          issues,
        },
        { status: 400 },
      ),
    ))

    await expect(fetchJson('/api/test')).rejects.toMatchObject({
      code: 'bad_request',
      issues,
      message: 'Invalid request body',
      status: 400,
    })
  })

  it('falls back for non-JSON error responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 502 })))

    await expect(fetchJson('/api/test')).rejects.toMatchObject({
      code: 'bad_gateway',
      message: 'Service unavailable',
      status: 502,
    })
  })

  it('normalizes fetch failures as unavailable errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed')
    }))

    await expect(fetchJson('/api/test')).rejects.toMatchObject({
      code: 'unavailable',
      message: 'Service unavailable',
      status: 503,
    })
  })

  it('does not normalize aborted fetches as unavailable errors', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError')
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw abortError
    }))

    await expect(fetchJson('/api/test')).rejects.toBe(abortError)
  })

  it('throws HttpError instances for failed responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Forbidden' }, { status: 403 })))

    await expect(fetchJson('/api/test')).rejects.toBeInstanceOf(HttpError)
  })
})

describe('getHttpErrorDisplay', () => {
  it('returns stable display metadata for retryable service errors', () => {
    expect(getHttpErrorDisplay(new HttpError(503, 'Service unavailable', {
      code: 'unavailable',
      requestId: 'req_test',
    }))).toEqual({
      description: 'The service is temporarily unavailable.',
      requestId: 'req_test',
      retryable: true,
      title: 'Service unavailable',
    })
  })

  it('returns stable display metadata for access errors', () => {
    expect(getHttpErrorDisplay(new HttpError(403, 'Access denied'))).toMatchObject({
      description: 'You do not have access to this resource.',
      retryable: false,
      title: 'Access denied',
    })
  })

  it('falls back for unknown errors', () => {
    expect(getHttpErrorDisplay(new Error('boom'))).toEqual({
      description: 'The request could not be completed. Try again, or check back later.',
      retryable: false,
      title: 'Something went wrong',
    })
  })
})
