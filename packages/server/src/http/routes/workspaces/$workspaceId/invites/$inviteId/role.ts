import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { updateWorkspaceInviteRoleForUser } from '@/server/workspace/settings'

const bodySchema = z.object({
  role: z.enum(['admin', 'member']),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/invites/:inviteId/role', {
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string; inviteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, bodySchema)
    return json(await updateWorkspaceInviteRoleForUser(session.user.id, params.workspaceId, params.inviteId, body.role))
  }),
})
