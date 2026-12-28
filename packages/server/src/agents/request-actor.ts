import { AsyncLocalStorage } from 'node:async_hooks'

export type AgentRequestActor = { agentId: string; ownerUserId: string }
export const agentRequestScope = new AsyncLocalStorage<{ actor?: AgentRequestActor }>()

export function recordAgentRequestActor(actor: AgentRequestActor) {
  const scope = agentRequestScope.getStore()
  if (scope) scope.actor = actor
}
