import { EventWindow, type EventListener, type Subscription } from '@/server/agents/event-window'
import type { AgentNoteEvent } from '@/server/agents/events'

const MAX_RETAINED_NOTES = 256
const retained = new Map<string, EventWindow>()
const subscribers = new Map<string, Set<EventListener>>()

function remove(noteId: string, listeners: Set<EventListener>, listener: EventListener) {
  listeners.delete(listener)
  if (!listeners.size && subscribers.get(noteId) === listeners) subscribers.delete(noteId)
}

export function agentNoteEventListenerCount(noteId: string) {
  return subscribers.get(noteId)?.size ?? 0
}

export const agentEvents = {
  publish(event: AgentNoteEvent) {
    const { noteId, type } = event
    const window = retained.get(noteId) ?? new EventWindow()
    window.append(event)
    retained.delete(noteId)
    retained.set(noteId, window)
    if (retained.size > MAX_RETAINED_NOTES) {
      const oldest = retained.keys().next().value
      if (oldest !== undefined) retained.delete(oldest)
    }
    const listeners = subscribers.get(noteId)
    if (!listeners) return
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        remove(noteId, listeners, listener)
        console.error('[agent-events] listener failed', { error, noteId, type })
      }
    }
  },

  list(noteId: string, after: string | null) {
    return (retained.get(noteId) ?? new EventWindow()).list(after)
  },

  subscribe(noteId: string, listener: EventListener, subscription?: Subscription) {
    const listeners = subscribers.get(noteId) ?? new Set<EventListener>()
    subscribers.set(noteId, listeners)
    listeners.add(listener)
    subscription?.ready(subscription.after ? agentEvents.list(noteId, subscription.after) : undefined)
    return () => remove(noteId, listeners, listener)
  },

  acknowledge(noteId: string, client: string, id: string) {
    retained.get(noteId)?.acknowledge(client, id)
  },
}
