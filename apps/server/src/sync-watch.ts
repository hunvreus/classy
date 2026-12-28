import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { ApiError } from '@/server/api-error'
import { subscribeWorkspaceEvents } from '@/server/workspace/events'
import { WatchBatch, type WatchSocket } from '@/server/drive/watch-batch'
import { affectsDrive, openWatch } from '@/server/drive/watch'

export function syncWatch() {
  const server = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  const groups = new Map<string, { sockets: Set<WatchSocket>, unsubscribe: () => void }>()
  function join(workspace: string, socket: WatchSocket) {
    let group = groups.get(workspace)
    if (!group) {
      const sockets = new Set<WatchSocket>()
      const batch = new WatchBatch(() => sockets)
      const unsubscribe = subscribeWorkspaceEvents(workspace, event => {
        if (affectsDrive(event.type)) void batch.schedule()
      })
      group = { sockets, unsubscribe }
      groups.set(workspace, group)
    }
    group.sockets.add(socket)
    return () => {
      group.sockets.delete(socket)
      if (!group.sockets.size) {
        group.unsubscribe()
        groups.delete(workspace)
      }
    }
  }
  return {
    async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const authorization = request.headers.authorization
      let initial: Awaited<ReturnType<typeof openWatch>>
      try {
        initial = await openWatch(authorization)
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 503
        socket.end(`HTTP/1.1 ${status} Watch unavailable\r\nConnection: close\r\n\r\n`)
        return
      }
      server.handleUpgrade(request, socket, head, (client) => {
        const unsubscribe = join(initial.workspace, {
          get readyState() { return client.readyState },
          send: message => client.send(message),
          close: (code, reason) => client.close(code, reason),
          deserializeAttachment: () => initial,
          serializeAttachment: watch => { initial = watch },
        })
        let alive = true
        const timer = setInterval(() => {
          if (!alive) return client.terminate()
          alive = false
          client.ping()
          // Data reads happen on changes and client recovery checks.
        }, 25_000)
        client.on('pong', () => {
          alive = true
        })
        client.on('error', () => client.terminate())
        client.on('close', () => {
          clearInterval(timer)
          unsubscribe()
        })
        client.send('sync')
      })
    },
    close() {
      for (const client of server.clients) client.terminate()
      server.close()
    },
  }
}
