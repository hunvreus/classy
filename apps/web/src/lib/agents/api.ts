import { fetchJson } from '@/lib/http'
export type ConnectionScope = { access: 'view' | 'edit'; selectedWorkspaces: string[] | null }
export type PersonalAgent = ConnectionScope & {
  oauthClientId: string | null
  id: string
  name: string
  ownerUserId: string
  tokenPrefix: string
  createdAt: string
  expiresAt: string|null
  lastUsedAt: string | null
}

export function listPersonalAgents() {
  return fetchJson<{ agents: PersonalAgent[] }>('/api/user/agents')
}

export function updateConnection(agentId: string, scope: ConnectionScope) {
  return fetchJson('/api/user/agents', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, ...scope }),
  })
}

export function createPersonalAgent(input: ConnectionScope & { name: string; expiresInDays: number }) {
  return fetchJson<{ agent: PersonalAgent; token: string }>('/api/user/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function revokePersonalAgent(agentId: string) {
  return fetchJson<{ ok: true }>('/api/user/agents', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId }),
  })
}
