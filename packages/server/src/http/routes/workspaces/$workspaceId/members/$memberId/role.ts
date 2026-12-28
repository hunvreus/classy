import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { updateWorkspaceMemberRoleForUser } from '@/server/workspace/settings'

const bodySchema = z.object({
  role: z.enum(['admin', 'member']),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/members/:memberId/role', {
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string; memberId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, bodySchema)
    return json(await updateWorkspaceMemberRoleForUser(session.user.id, params.workspaceId, params.memberId, body.role))
  }),
})
