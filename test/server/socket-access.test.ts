import { expect, it, vi } from 'vitest'
import { SocketAccess } from '../../apps/worker/src/product/access'
import { ApiError } from '@/server/api-error'

it('reuses checks for awareness only and honors invalidation, expiry and denial', async () => {
  const access = new SocketAccess()
  const socket = {}
  const check = vi.fn(async () => true)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    for (let i = 0; i < 20; i++) expect(await access.allow(socket, true, check)).toBe(true)
    expect(check).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(2000)
    await access.allow(socket, true, check)
    await access.allow({}, true, check)
    access.invalidate(socket)
    await access.allow(socket, true, check)
    expect(check).toHaveBeenCalledTimes(4)
    check.mockRejectedValueOnce(new ApiError(403, 'revoked'))
    expect(await access.allow(socket, false, check)).toBe(false)
    check.mockRejectedValueOnce(new Error('directory offline'))
    await expect(access.allow(socket, true, check)).rejects.toThrow('directory offline')
  } finally {
    clock.mockRestore()
  }
})
