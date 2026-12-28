import { waitUntil } from 'cloudflare:workers'
import type { EventListener, Replay, Subscription } from '@/server/agents/event-window'
import type { AgentNoteEvent } from '@/server/agents/events'
import { bindings } from './bindings'

function topic(noteId: string) {
  return bindings.EVENTS.getByName('classy_agent_events:' + noteId)
}

function endpoint(after?: string | null) {
  const url = new URL('https://topic/agent')
  if (after) url.searchParams.set('after', after)
  return url
}

async function post(noteId: string, path: string, data: unknown) {
  const response = await topic(noteId).fetch('https://topic/' + path, { method: 'POST', body: JSON.stringify(data) })
  if (!response.ok) throw new Error('Agent event delivery failed')
}

export const agentEvents = {
  publish(event: AgentNoteEvent) {
    waitUntil(post(event.noteId, 'agent', event).catch(error => console.warn('Agent event delivery failed', { error })))
  },

  async list(noteId: string, after: string | null) {
    const response = await topic(noteId).fetch(endpoint(after))
    if (!response.ok) throw new Error('Agent events unavailable')
    return response.json<Replay>()
  },

  subscribe(noteId: string, listener: EventListener, subscription?: Subscription) {
    let closed = false
    let socket: WebSocket | undefined
    const close = () => {
      if (!closed) subscription?.close()
    }
    async function connect() {
      const response = await topic(noteId).fetch(endpoint(subscription?.after), { headers: { Upgrade: 'websocket' } })
      if (!response.webSocket) throw new Error('Agent subscription unavailable')
      socket = response.webSocket
      socket.accept()
      if (closed) return socket.close()
      // The topic registers the socket and captures its replay in one turn.
      // On transport failure, let the SSE client resume from its last ID.
      let ready = false
      socket.addEventListener('message', ({ data }) => {
        if (closed) return
        try {
          const value = JSON.parse(String(data))
          if (ready) listener(value)
          else {
            ready = true
            subscription?.ready(value.replay)
          }
        } catch { close() }
      })
      socket.addEventListener('close', close)
      socket.addEventListener('error', close)
    }
    void connect().catch(close)
    return () => {
      closed = true
      socket?.close()
    }
  },

  acknowledge(noteId: string, client: string, id: string) {
    return post(noteId, 'ack', { client, id })
  },
}
