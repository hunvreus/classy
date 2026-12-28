import { agentRequestScope } from '@/server/agents/request-actor'

export type ActorRef =
  | { kind: 'agent'; agentId: string }
  | { kind: 'user'; userId: string; desktop?:boolean }

export function desktopActorName(name: string | null) {
  return name?.trim() ? `${name.trim()} via Desktop` : 'Desktop'
}

export function userActorRef(userId: string): ActorRef {
  return { kind: 'user', userId }
}

export function actingUserRef(userId: string): ActorRef {
  const actor = agentRequestScope.getStore()?.actor
  return actor?.ownerUserId === userId ? agentActorRef(actor.agentId) : userActorRef(userId)
}

export function agentActorRef(agentId: string): ActorRef {
  return { kind: 'agent', agentId }
}
