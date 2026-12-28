import { EventEmitter } from 'node:events'
import WebSocket from 'ws'

type Identity = { noteId: string; userId: string; workspaceId: string }

// y-websocket consumes messages synchronously. Queue permission checks in
// wire order and let the last received frame finish before its close event
// releases the room. Revocation, unlike an ordinary close, stops input now.
export class RoomConnection extends EventEmitter {
  private pending = Promise.resolve()
  private stopped = false

  constructor(
    private readonly socket: WebSocket,
    readonly identity: Identity,
    check: () => Promise<boolean>,
  ) {
    super()
    // Transport failures still drain received frames through the close handler.
    socket.on('error', () => socket.terminate())
    socket.on('pong', () => this.emit('pong'))
    socket.on('message', data => {
      if (this.stopped) return
      // Bound queued work even if the directory is slow. A read can
      // contain several frames, so only the last one resumes the socket.
      socket.pause()
      const frame = this.pending.then(async () => {
        if (this.stopped) return
        if (!await check()) return this.revoke()
        if (!this.stopped) this.emit('message', data)
      }).catch(() => {
        this.stop(1011, 'Access check unavailable')
      })
      this.pending = frame
      void frame.then(() => {
        if (frame === this.pending && !this.stopped) socket.resume()
      })
    })
    socket.on('close', () => {
      void this.pending.then(() => {
        this.stopped = true
        this.emit('close')
      })
    })
  }

  revoke() {
    this.stop(4001, 'Access changed')
  }

  private stop(code: number, reason: string) {
    if (this.stopped) return
    this.stopped = true
    this.socket.close(code, reason)
    this.socket.resume()
  }

  set binaryType(value: WebSocket['binaryType']) { this.socket.binaryType = value }
  get readyState() { return this.stopped ? WebSocket.CLOSED : WebSocket.OPEN }
  close() { this.socket.close() }
  ping() { this.socket.ping() }

  send(data: Uint8Array, options: object, done: (error?: Error) => void) {
    if (!this.stopped && this.socket.readyState === WebSocket.OPEN) this.socket.send(data, options, done)
  }
}
