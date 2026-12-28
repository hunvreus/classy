import { rm } from 'node:fs/promises'

import { afterEach, describe, expect, it } from 'vitest'

import { handleApiError } from '@/server/api'
import { readAvatarByFilename, requireAvatarFile, storeAvatarForUser } from '@/server/avatars/service'
import { pathForObjectKey } from '@/server/storage/object-store'

const storedFilenames = new Set<string>()

afterEach(async () => {
  await Promise.all([...storedFilenames].map((filename) =>
    rm(pathForObjectKey('uploads', `avatars/${filename}`), { force: true }),
  ))
  storedFilenames.clear()
})

describe('avatar upload', () => {
  it('uses the structured API error shape when the file is missing', async () => {
    const formData = new FormData()
    let error: unknown

    try {
      requireAvatarFile(formData)
    } catch (caught) {
      error = caught
    }

    const response = handleApiError(error, { requestId: 'req_avatar' })

    await expect(response.json()).resolves.toEqual({
      code: 'bad_request',
      error: 'Image file is required',
      requestId: 'req_avatar',
    })
    expect(response.status).toBe(400)
    expect(response.headers.get('X-Request-Id')).toBe('req_avatar')
  })

  it('stores avatars through the object store and reads them back', async () => {
    const file = new File([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ], 'avatar.png', { type: 'image/png' })

    const url = await storeAvatarForUser('user_1', file)
    const filename = url.slice('/api/avatars/'.length)
    storedFilenames.add(filename)

    const avatar = await readAvatarByFilename(filename)

    expect(url).toMatch(/^\/api\/avatars\/user_1-[a-f0-9-]+\.png$/)
    expect(avatar.contentType).toBe('image/png')
    expect([...avatar.file]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  })

  it('rejects avatars whose bytes do not match the declared image type', async () => {
    const file = new File(['not a png'], 'avatar.png', { type: 'image/png' })

    await expect(storeAvatarForUser('user_1', file)).rejects.toThrow('Image bytes do not match the declared type.')
  })
})
