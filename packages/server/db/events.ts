import type { EventOptions } from '@/server/events/pubsub'

// All consumers run inside the exclusive volume owner.
export function createEvents<T>(options: EventOptions<T>) {
  type Listener = (event: T) => void
  const subscribers = new Map<string, Set<Listener>>()
  return {
    subscribe(key: string, listener: Listener) {
      const group = subscribers.get(key) ?? new Set<Listener>()
      subscribers.set(key, group)
      group.add(listener)
      return () => {
        group.delete(listener)
        if (!group.size) subscribers.delete(key)
      }
    },
    publish(event: T) {
      for (const listener of subscribers.get(options.getKey(event)) ?? []) listener(event)
    },
  }
}

export { agentEvents } from './agent-events'
