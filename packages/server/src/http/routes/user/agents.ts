import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'
import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import {
  updateConnection,
  createPersonalAgentForUser,
  listPersonalAgentsForUser,
  revokePersonalAgentForUser,
} from '@/server/agents/service'

const scope = z.object({
  access: z.enum(['view', 'edit']),
  selectedWorkspaces: z.array(z.string().min(1).max(120)).min(1).max(500).nullable(),
})
const createSchema = scope.extend({
  name: z.string().trim().min(2).max(80),
  expiresInDays: z.number().int().min(1).max(365).default(30),
})
const revokeSchema = z.object({ agentId: z.string().min(1) })
export const endpoint = defineEndpoint('/api/user/agents', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json(await listPersonalAgentsForUser(session.user.id))
  }),
  POST: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json(
      await createPersonalAgentForUser(session.user.id, await parseJsonBody(request, createSchema)),
      { status: 201 },
    )
  }),
  PATCH: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const { agentId, ...settings } = await parseJsonBody(request, scope.extend(revokeSchema.shape))
    return json(await updateConnection(session.user.id, agentId, settings))
  }),
  DELETE: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, revokeSchema)
    return json(await revokePersonalAgentForUser(session.user.id, body.agentId))
  }),
})
