type Logger = {
  warn: (message: string, context: Record<string, unknown>) => void
}

export type EventOptions<TEvent> = {
  channel: string
  getKey: (event: TEvent) => string
  logger?: Logger
  notifyEvent?: (event: TEvent) => TEvent
  parse: (payload: unknown) => TEvent | null
}
