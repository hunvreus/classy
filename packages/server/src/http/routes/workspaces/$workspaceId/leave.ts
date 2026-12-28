import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { leaveWorkspaceForUser } from '@/server/workspace/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/leave', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await leaveWorkspaceForUser(session.user.id, params.workspaceId))
  }),
})
