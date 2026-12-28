import { agentManifest } from '@/server/agents/discovery'
import { defineEndpoint } from '@/server/http/endpoint'

export const endpoint = defineEndpoint('/.well-known/agent.json', {
  GET: () => Response.json(agentManifest()),
})
