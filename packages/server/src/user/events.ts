import { parseUserEvent, type UserEvent } from '@/lib/user/events'
import { createEvents } from '@/db/events'

const userEvents = createEvents<UserEvent>({
  channel: 'classy_user_events',
  getKey: (event) => event.userId,
  logger: { warn: (message, context) => console.warn(message, context) },
  parse: parseUserEventPayload,
})

/**
 * Subscribes to events for one user.
 * Side effects: registers a local listener and starts the event listener on demand.
 */
export function subscribeUserEvents(userId: string, listener: (event: UserEvent) => void) {
  return userEvents.subscribe(userId, listener)
}

/**
 * Emits a user event locally and to other app processes through the configured event transport.
 * Side effects: invokes active local SSE listeners and publishes to the event transport.
 */
export function publishUserEvent(event: UserEvent) {
  userEvents.publish(event)
}

function parseUserEventPayload(payload: unknown) {
  return parseUserEvent(JSON.stringify(payload))
}
