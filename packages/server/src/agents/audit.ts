import { db } from '@/db'
import { auditEvents } from '@/db/app-schema'
import type { AgentRequestActor } from '@/server/agents/request-actor'

export async function auditAgentRequest(actor: AgentRequestActor, request: Request, requestId: string, status: number) {
  await db.insert(auditEvents).values({
    id: crypto.randomUUID(), actorKind: 'agent', actorAgentId: actor.agentId,
    actorUserId: actor.ownerUserId, source: 'agent-api', action: `${request.method} ${new URL(request.url).pathname}`,
    status: status < 400 ? 'success' : 'failed', metadata: { httpStatus: status },
    requestId, userAgent: request.headers.get('user-agent'), createdAt: new Date(),
  })
}
