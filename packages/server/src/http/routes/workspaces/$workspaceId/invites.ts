import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { inviteWorkspaceMemberForUser } from '@/server/workspace/settings'

const createInviteBodySchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(['admin', 'member']).default('member'),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/invites', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, createInviteBodySchema)
    return json(await inviteWorkspaceMemberForUser(session.user.id, params.workspaceId, body), { status: 201 })
  }),
})
