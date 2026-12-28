import type { AgentNoteEvent } from './events'

export const MAX_EVENTS = 500

export type Replay = {
  events: AgentNoteEvent[]
  nextCursor: string | null
  reset?: boolean
}

export type Subscription = {
  after: string | null
  ready: (replay?: Replay) => void
  close: () => void
}

export type EventListener = (event: AgentNoteEvent) => void

// A bounded window of wake signals per note. Never rely on these records for
// note content. An unknown cursor tells the reader to fetch a fresh snapshot.
export class EventWindow {
  private readonly events: AgentNoteEvent[] = []
  private readonly acknowledgements = new Map<string, string>()

  append(event: AgentNoteEvent) {
    this.events.push(event)
    if (this.events.length > MAX_EVENTS) this.events.shift()
  }

  list(after: string | null): Replay {
    const index = after ? this.events.findIndex(event => event.id === after) : -1
    const reset = !!after && after !== '0' && index < 0
    return {
      events: this.events.slice(index + 1),
      nextCursor: this.events.at(-1)?.id ?? null,
      ...(reset && { reset: true }),
    }
  }

  acknowledge(client: string, id: string) {
    if (!this.events.some(event => event.id === id)) return
    this.acknowledgements.delete(client)
    this.acknowledgements.set(client, id)
    if (this.acknowledgements.size > MAX_EVENTS) {
      const oldest = this.acknowledgements.keys().next().value
      if (oldest !== undefined) this.acknowledgements.delete(oldest)
    }
  }
}
