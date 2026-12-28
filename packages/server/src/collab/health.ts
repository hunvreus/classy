export type CollabHealthInput = {
  now?: Date
}

type CollabHealth = {
  ok: true
  service: 'collab'
  time: string
}

export type CollabMetricsInput = {
  activeDocs: number
  agentPresence: number
  connections: number
}

export type CollabMetrics = {
  metrics: {
    activeDocs: number
    agentPresence: number
    connections: number
  }
  ok: true
}

export function readCollabHealth(input: CollabHealthInput) {
  const body: CollabHealth = {
    ok: true,
    service: 'collab',
    time: (input.now ?? new Date()).toISOString(),
  }

  return {
    body,
    status: 200,
  }
}

export function readCollabMetrics(input: CollabMetricsInput): CollabMetrics {
  return {
    metrics: {
      activeDocs: input.activeDocs,
      agentPresence: input.agentPresence,
      connections: input.connections,
    },
    ok: true,
  }
}
