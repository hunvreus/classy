import { ApiError } from '@/server/api-error'

// The caller serializes messages per document. Only cursor packets may
// reuse a recent check. Content reads and writes always reauthorize.
export class SocketAccess {
  private readonly checked = new WeakMap<object, number>()

  invalidate(socket: object) {
    this.checked.delete(socket)
  }

  async allow(socket: object, awareness: boolean, verify: () => Promise<boolean>) {
    const now = Date.now()
    if (awareness && now < (this.checked.get(socket) ?? 0)) return true
    this.invalidate(socket)
    try {
      if (!await verify()) return false
      this.checked.set(socket, now + 1000)
      return true
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return false
      throw error
    }
  }
}
