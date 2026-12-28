import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/server/api'
import { readAvatarByFilename } from '@/server/avatars/service'
import { endpoint as Route } from '@/server/http/routes/avatars/$file'

vi.mock('@/server/avatars/service', () => ({
  readAvatarByFilename: vi.fn(),
}))

const readAvatarByFilenameMock = vi.mocked(readAvatarByFilename)

type AvatarGetHandler = (context: {
  params: { file: string }
  request: Request
}) => Promise<Response>

const avatarHandlers = Route.handlers as { GET: AvatarGetHandler }
const getAvatar = avatarHandlers.GET

describe('avatar file route', () => {
  it('serves avatar bytes with cache, content type, and request id headers', async () => {
    readAvatarByFilenameMock.mockResolvedValueOnce({
      contentType: 'image/png',
      file: Buffer.from('avatar-bytes'),
    })

    const response = await getAvatar({
      params: { file: 'avatar.png' },
      request: new Request('https://classy.test/api/avatars/avatar.png'),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('Content-Type')).toBe('image/png')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    await expect(response.arrayBuffer().then((value) => [...new Uint8Array(value)])).resolves.toEqual([
      ...Buffer.from('avatar-bytes'),
    ])
    expect(readAvatarByFilenameMock).toHaveBeenCalledWith('avatar.png')
  })

  it('wraps avatar read errors with the structured request id response', async () => {
    readAvatarByFilenameMock.mockRejectedValueOnce(new ApiError(404, 'Avatar not found'))

    const response = await getAvatar({
      params: { file: 'missing.png' },
      request: new Request('https://classy.test/api/avatars/missing.png'),
    })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Avatar not found',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('hides unexpected avatar read failures behind the structured error response', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const error = new Error('disk exploded')
      readAvatarByFilenameMock.mockRejectedValueOnce(error)

      const response = await getAvatar({
        params: { file: 'broken.png' },
        request: new Request('https://classy.test/api/avatars/broken.png'),
      })
      const body = await response.json()

      expect(response.status).toBe(500)
      expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
      expect(body).toEqual({
        code: 'internal_server_error',
        error: 'Internal server error',
        requestId: response.headers.get('X-Request-Id'),
      })
      expect(consoleError).toHaveBeenCalledWith('[api] request failed', {
        error,
        errorCode: 'internal_server_error',
        method: 'GET',
        path: '/api/avatars/broken.png',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })
})
