import { MAX_EVENTS } from './event-window'
import { subscribeAgentNoteEvents, type AgentNoteEvent } from './events'

function frame(event: AgentNoteEvent) {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

export function createAgentNoteEventStream(noteId: string, request: Request, authorize: () => Promise<void>) {
  const encoder = new TextEncoder()
  const after = request.headers.get('Last-Event-ID') || new URL(request.url).searchParams.get('after')
  let cancel = () => {}

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (request.signal.aborted) return controller.close()
      let closed = false
      let heartbeat: ReturnType<typeof setInterval> | undefined
      let queued = 0
      let pending = Promise.resolve()
      const abort = () => {
        if (closed) return
        cancel()
        controller.close()
      }
      const send = (chunks: string[]) => {
        if (closed || !chunks.length) return
        // Bound both pending checks and already encoded chunks. A slow client
        // can reconnect with its last event ID rather than accumulating data.
        if (queued >= MAX_EVENTS || (controller.desiredSize ?? 0) <= -MAX_EVENTS) return abort()
        queued++
        pending = pending.then(async () => {
          if (closed) return
          await authorize()
          if (closed) return
          queued--
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        }).catch(abort)
      }
      const unsubscribe = subscribeAgentNoteEvents(noteId, event => send([frame(event)]), {
        after,
        close: abort,
        ready(replay) {
          if (closed) return
          controller.enqueue(encoder.encode(': connected\n\n'))
          heartbeat = setInterval(() => send([': ping\n\n']), 25_000)
          if (replay) {
            const chunks = replay.events.map(frame)
            if (replay.reset) chunks.unshift('id:\nevent: reset\ndata: {"reason":"cursor_expired"}\n\n')
            send(chunks)
          }
        },
      })
      cancel = () => {
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
        request.signal.removeEventListener('abort', abort)
      }
      request.signal.addEventListener('abort', abort, { once: true })
    },
    cancel() { cancel() },
  })
}
