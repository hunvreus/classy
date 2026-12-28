import { waitUntil } from 'cloudflare:workers'
import type { EventOptions } from '../../../../packages/server/src/events/pubsub'
import { bindings } from './bindings'

// Each SSE connection owns its own outgoing subscriptions. Streams cannot be
// shared between unrelated Worker request contexts.
export function createEvents<T>(options: EventOptions<T>) {
  const topic = (key: string) => bindings.EVENTS.getByName(options.channel + ':' + key)
  return {
    subscribe(key: string, listener: (event: T) => void) {
      let closed = false
      let socket: WebSocket | undefined
      let retry: ReturnType<typeof setTimeout> | undefined
      async function connect() {
        if (closed) return
        try {
          const response = await topic(key).fetch('https://topic/', { headers: { Upgrade: 'websocket' } })
          if (!response.webSocket) throw new Error('Subscription unavailable')
          socket = response.webSocket
          socket.accept()
          if (closed) return socket.close()
          socket.addEventListener('message', ({ data }) => {
            const event = options.parse(JSON.parse(String(data)))
            if (event && !closed) listener(event)
          })
          socket.addEventListener('close', () => {
            if (!closed) retry = setTimeout(connect, 1000)
          })
        } catch (error) {
          options.logger?.warn('Subscription failed', { error })
          if (!closed) retry = setTimeout(connect, 1000)
        }
      }
      void connect()
      return () => {
        closed = true
        clearTimeout(retry)
        socket?.close()
      }
    },
    publish(event: T) {
      const body = JSON.stringify(options.notifyEvent?.(event) ?? event)
      waitUntil(topic(options.getKey(event)).fetch('https://topic/', { method: 'POST', body })
        .catch(error => options.logger?.warn('Event delivery failed', { error })))
    },
  }
}

export { agentEvents } from './agent-events'
