import { watchCursors, type openWatch } from './watch'

type Watch = Awaited<ReturnType<typeof openWatch>>

export interface WatchSocket {
  readonly readyState: number
  send(message: string): void
  close(code: number, reason: string): void
  deserializeAttachment(): unknown
  serializeAttachment(watch: Watch): void
}

export class WatchBatch {
  constructor(private readonly sockets: () => Iterable<WatchSocket>) {}

  schedule() {
    this.pending = true
    if (!this.flushing) return this.flush()
  }

  private pending = false
  private flushing = false

  // Keep one ordered batch in flight. A change during the read schedules
  // another batch, so an older result cannot overwrite a newer cursor.
  private async flush() {
    this.flushing = true
    try {
      while (this.pending) {
        await new Promise(resolve => setTimeout(resolve, 100))
        this.pending = false
        const watches = new Map<WatchSocket, Watch>()
        for (const socket of this.sockets()) {
          const watch = socket.deserializeAttachment() as Watch | null
          if (watch && socket.readyState === 1) watches.set(socket, watch)
        }
        const devices = [...watches.values()]
        if (!devices.length) continue
        try {
          const cursors = await watchCursors(devices[0].workspace, devices.map(w => w.device))
          for (const [socket, watch] of watches) {
            if (socket.readyState !== 1) continue
            const cursor = cursors.get(watch.device.id)
            if (!cursor) socket.close(1008, 'Check device access')
            else if (cursor !== watch.cursor) {
              try {
                socket.send('sync')
                socket.serializeAttachment({ ...watch, cursor })
              } catch {
                socket.close(1011, 'Reconnect')
              }
            }
          }
        } catch {
          for (const socket of watches.keys()) if (socket.readyState === 1) socket.close(1011, 'Reconnect')
        }
      }
    } finally {
      this.flushing = false
    }
  }
}
