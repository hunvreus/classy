import { lookup } from 'node:dns/promises'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import { getImagePreview, getLinkPreview } from '@/server/preview/service'
import { endpoint as PreviewRoute } from '@/server/http/routes/preview'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}))

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/preview/service', () => ({
  getImagePreview: vi.fn(),
  getLinkPreview: vi.fn(),
}))

const lookupMock = vi.mocked(lookup)
const requireSessionMock = vi.mocked(requireSession)
const getImagePreviewMock = vi.mocked(getImagePreview)
const getLinkPreviewMock = vi.mocked(getLinkPreview)

type PreviewHandler = (context: { request: Request }) => Promise<Response>

const previewHandlers = PreviewRoute.handlers as { GET: PreviewHandler }

function request(path: string) {
  return new Request(`https://classy.test${path}`)
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

function expectNoPreviewFetch() {
  expect(getLinkPreviewMock).not.toHaveBeenCalled()
  expect(getImagePreviewMock).not.toHaveBeenCalled()
}

describe('preview route', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
    getLinkPreviewMock.mockResolvedValue({
      description: 'Example description',
      favicon: 'https://example.com/favicon.ico',
      title: 'Example',
      url: 'https://example.com/',
    })
    getImagePreviewMock.mockResolvedValue({
      bytes: 123,
      contentType: 'image/png',
      format: 'PNG',
      url: 'https://example.com/image.png',
    })
  })

  it('fetches link previews for authenticated public URLs', async () => {
    const response = await previewHandlers.GET({
      request: request('/api/preview?kind=link&url=https%3A%2F%2Fexample.com'),
    })

    await expect(response.json()).resolves.toEqual({
      description: 'Example description',
      favicon: 'https://example.com/favicon.ico',
      title: 'Example',
      url: 'https://example.com/',
    })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(lookupMock).toHaveBeenCalledWith('example.com', { all: true, verbatim: true })
    expect(getLinkPreviewMock).toHaveBeenCalledWith('https://example.com/')
    expect(getImagePreviewMock).not.toHaveBeenCalled()
  })

  it('fetches image previews for authenticated public URLs', async () => {
    const response = await previewHandlers.GET({
      request: request('/api/preview?kind=image&url=https%3A%2F%2Fexample.com%2Fimage.png'),
    })

    await expect(response.json()).resolves.toEqual({
      bytes: 123,
      contentType: 'image/png',
      format: 'PNG',
      url: 'https://example.com/image.png',
    })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(lookupMock).toHaveBeenCalledWith('example.com', { all: true, verbatim: true })
    expect(getImagePreviewMock).toHaveBeenCalledWith('https://example.com/image.png')
    expect(getLinkPreviewMock).not.toHaveBeenCalled()
  })

  it('rejects missing URLs before DNS or preview fetches', async () => {
    const response = await previewHandlers.GET({
      request: request('/api/preview?kind=link'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid url',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(lookupMock).not.toHaveBeenCalled()
    expectNoPreviewFetch()
  })

  it('rejects invalid preview kinds before DNS or preview fetches', async () => {
    const response = await previewHandlers.GET({
      request: request('/api/preview?kind=video&url=https%3A%2F%2Fexample.com'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid preview kind',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(lookupMock).not.toHaveBeenCalled()
    expectNoPreviewFetch()
  })

  it.each([
    ['malformed URLs', 'not-a-url'],
    ['unsupported protocols', 'file:///etc/passwd'],
    ['localhost hostnames', 'http://localhost/admin'],
    ['localhost subdomains', 'http://app.localhost/admin'],
    ['direct private IPv4 addresses', 'http://192.168.1.10/admin'],
    ['direct loopback IPv4 addresses', 'http://127.0.0.1/admin'],
    ['direct loopback IPv6 addresses', 'http://[::1]/admin'],
  ])('rejects %s before preview fetches', async (_label, url) => {
    const response = await previewHandlers.GET({
      request: request(`/api/preview?url=${encodeURIComponent(url)}`),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid url',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoPreviewFetch()
  })

  it.each([
    ['loopback IPv4', '127.0.0.1'],
    ['private IPv4', '10.1.2.3'],
    ['link-local IPv4', '169.254.1.2'],
    ['unique local IPv6', 'fc00::1'],
    ['NAT64', '64:ff9b::7f00:1'],
    ['6to4', '2002:7f00:1::'],
    ['expanded loopback', '0:0:0:0:0:0:0:1'],
    ['IPv4-mapped loopback IPv6', '::ffff:127.0.0.1'],
  ])('rejects hostnames that resolve to %s before preview fetches', async (_label, address) => {
    lookupMock.mockResolvedValueOnce([{ address, family: address.includes(':') ? 6 : 4 }] as never)

    const response = await previewHandlers.GET({
      request: request('/api/preview?url=https%3A%2F%2Fprivate.example'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid url',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(lookupMock).toHaveBeenCalledWith('private.example', { all: true, verbatim: true })
    expectNoPreviewFetch()
  })

  it('rejects hostnames when any resolved address is private', async () => {
    lookupMock.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ] as never)

    const response = await previewHandlers.GET({
      request: request('/api/preview?url=https%3A%2F%2Fmixed.example'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid url',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(lookupMock).toHaveBeenCalledWith('mixed.example', { all: true, verbatim: true })
    expectNoPreviewFetch()
  })

  it('rejects unauthenticated preview requests before URL validation or DNS', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await previewHandlers.GET({
      request: request('/api/preview?kind=video&url=https%3A%2F%2Fexample.com'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(lookupMock).not.toHaveBeenCalled()
    expectNoPreviewFetch()
  })
})
