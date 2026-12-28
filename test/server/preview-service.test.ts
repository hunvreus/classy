import { EventEmitter } from 'node:events'
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, RequestOptions } from 'node:http'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { lookup } from 'node:dns/promises'
import { Readable } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getImagePreview, getLinkPreview } from '@/server/preview/service'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}))

vi.mock('node:http', async () => {
  const actual = await vi.importActual<typeof import('node:http')>('node:http')
  return {
    ...actual,
    request: vi.fn(),
  }
})

vi.mock('node:https', async () => {
  const actual = await vi.importActual<typeof import('node:https')>('node:https')
  return {
    ...actual,
    request: vi.fn(),
  }
})

const lookupMock = vi.mocked(lookup)
const httpRequestMock = vi.mocked(httpRequest) as unknown as ReturnType<typeof vi.fn>
const httpsRequestMock = vi.mocked(httpsRequest) as unknown as ReturnType<typeof vi.fn>

function publicAddress(address: string, family: 4 | 6 = 4) {
  return [{ address, family }] as never
}

function response(statusCode: number, headers: IncomingHttpHeaders = {}, body = '') {
  const message = Readable.from(body ? [body] : []) as IncomingMessage
  message.statusCode = statusCode
  message.headers = headers
  return message
}

function queueResponse(
  requestMock: ReturnType<typeof vi.fn>,
  message: IncomingMessage,
) {
  requestMock.mockImplementationOnce((_options: RequestOptions, callback: (message: IncomingMessage) => void) => {
    const clientRequest = new EventEmitter() as ClientRequest
    clientRequest.destroy = vi.fn()
    clientRequest.end = vi.fn(() => {
      callback(message)
      return clientRequest
    })
    clientRequest.setTimeout = vi.fn()
    return clientRequest
  })
}

describe('preview service', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('retries metadata-free pages and caches the first usable card', async () => {
    const url = 'https://retry.example/page'
    lookupMock.mockResolvedValue(publicAddress('93.184.216.34'))
    queueResponse(httpsRequestMock, response(200, {}, '<title>  </title>'))
    queueResponse(httpsRequestMock, response(200, {}, '<title>Recovered</title>'))

    expect((await getLinkPreview(url)).title).toBeNull()
    expect((await getLinkPreview(url)).title).toBe('Recovered')
    expect((await getLinkPreview(url)).title).toBe('Recovered')
    expect(httpsRequestMock).toHaveBeenCalledTimes(2)
  })

  it('pins link preview requests to the validated address while preserving host and SNI', async () => {
    lookupMock.mockResolvedValueOnce(publicAddress('93.184.216.34'))
    queueResponse(
      httpsRequestMock,
      response(200, {}, '<html><head><title>Example</title></head></html>'),
    )

    const preview = await getLinkPreview('https://example.com/page?x=1')

    expect(preview).toMatchObject({
      favicon: 'https://example.com/favicon.ico',
      title: 'Example',
      url: 'https://example.com/page?x=1',
    })
    expect(httpsRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        family: 4,
        headers: expect.objectContaining({
          Host: 'example.com',
          'user-agent': 'classy-link-preview',
        }),
        hostname: '93.184.216.34',
        path: '/page?x=1',
        protocol: 'https:',
        servername: 'example.com',
      }),
      expect.any(Function),
    )
    expect(httpRequestMock).not.toHaveBeenCalled()
  })

  it('re-validates redirects before making the redirected request', async () => {
    lookupMock
      .mockResolvedValueOnce(publicAddress('93.184.216.34'))
      .mockResolvedValueOnce(publicAddress('169.254.169.254'))
    queueResponse(
      httpsRequestMock,
      response(302, { location: 'http://metadata.internal/latest' }),
    )

    await expect(getLinkPreview('https://redirect-private.example/start')).rejects.toMatchObject({
      message: 'Invalid url',
      status: 400,
    })

    expect(httpsRequestMock).toHaveBeenCalledTimes(1)
    expect(httpRequestMock).not.toHaveBeenCalled()
  })

  it('pins each validated redirect hop before fetching the final preview', async () => {
    lookupMock
      .mockResolvedValueOnce(publicAddress('93.184.216.34'))
      .mockResolvedValueOnce(publicAddress('93.184.216.35'))
    queueResponse(
      httpsRequestMock,
      response(302, { location: '/final' }),
    )
    queueResponse(
      httpsRequestMock,
      response(200, {}, '<html><head><title>Final</title></head></html>'),
    )

    const preview = await getLinkPreview('https://redirect-public.example/start')

    expect(preview).toMatchObject({
      title: 'Final',
      url: 'https://redirect-public.example/final',
    })
    expect(httpsRequestMock).toHaveBeenCalledTimes(2)
    expect(httpsRequestMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        headers: expect.objectContaining({
          Host: 'redirect-public.example',
        }),
        hostname: '93.184.216.35',
        path: '/final',
        servername: 'redirect-public.example',
      }),
      expect.any(Function),
    )
  })

  it.each([404, 410])('reports a missing link for upstream %i', async status => {
    lookupMock.mockResolvedValueOnce(publicAddress('93.184.216.34'))
    queueResponse(httpsRequestMock, response(status))
    await expect(getLinkPreview('https://example.com/removed-' + status)).rejects.toMatchObject({
      status: 404, message: 'Link not found',
    })
  })

  it('rejects oversized link preview responses before buffering them fully', async () => {
    lookupMock.mockResolvedValueOnce(publicAddress('93.184.216.34'))
    queueResponse(
      httpsRequestMock,
      response(200, {}, 'x'.repeat(1024 * 1024 + 1)),
    )

    await expect(getLinkPreview('https://large.example/page')).rejects.toThrow('Preview upstream response too large')
  })

  it('pins image preview requests and reads metadata from response headers', async () => {
    lookupMock.mockResolvedValueOnce(publicAddress('93.184.216.34'))
    const imageResponse = response(200, {
      'content-length': '123',
      'content-type': 'image/png',
    })
    const destroy = vi.spyOn(imageResponse, 'destroy')
    queueResponse(httpsRequestMock, imageResponse)

    const preview = await getImagePreview('https://images.example/avatar.png')

    expect(preview).toEqual({
      bytes: 123,
      contentType: 'image/png',
      format: 'PNG',
      url: 'https://images.example/avatar.png',
    })
    expect(destroy).toHaveBeenCalledTimes(1)
    expect(httpsRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Host: 'images.example',
          'user-agent': 'classy-image-preview',
        }),
        hostname: '93.184.216.34',
      }),
      expect.any(Function),
    )
  })
})
