import { EventWindow } from '@/server/agents/event-window'
import { affectsDrive } from '@/server/drive/watch'
import { WatchBatch } from '@/server/drive/watch-batch'
import { replyToClose } from './connections'

export class Topic {
  constructor(private readonly ctx: DurableObjectState) {}

  private readonly batch = new WatchBatch(() => this.ctx.getWebSockets())

  private readonly agents = new EventWindow()

  async fetch(request: Request) {
    const url = new URL(request.url)
    const agent = url.pathname === '/agent'
    const after = url.searchParams.get('after')
    if (url.pathname === '/ack') {
      const { client, id } = await request.json<{ client: string, id: string }>()
      this.agents.acknowledge(client, id)
      return new Response(null, { status: 204 })
    }
    if (agent && request.method === 'GET' && !request.headers.has('Upgrade')) {
      return Response.json(this.agents.list(after))
    }
    if (request.method === 'POST') {
      const message = await request.text()
      if (agent) this.agents.append(JSON.parse(message))
      let drive = false
      for (const socket of this.ctx.getWebSockets()) {
        if (socket.readyState !== 1) continue
        if (socket.deserializeAttachment()) drive = true
        else {
          try { socket.send(message) } catch { socket.close(1011, 'Reconnect') }
        }
      }
      if (drive && affectsDrive(JSON.parse(message).type ?? '')) {
        const task = this.batch.schedule()
        if (task) this.ctx.waitUntil(task)
      }
      return new Response(null, { status: 204 })
    }
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    if (agent) {
      pair[1].send(JSON.stringify({ replay: after ? this.agents.list(after) : undefined }))
    } else if (url.pathname === '/drive') {
      pair[1].serializeAttachment(JSON.parse(request.headers.get('X-Drive-Watch')!))
      pair[1].send('sync')
    }
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  webSocketMessage(socket: WebSocket) { socket.close(1008, 'Receive only') }

  webSocketClose(socket: WebSocket, code: number, reason: string) { replyToClose(socket, code, reason) }
}
