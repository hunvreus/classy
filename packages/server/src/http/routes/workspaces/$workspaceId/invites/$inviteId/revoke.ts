import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { revokeWorkspaceInviteForUser } from '@/server/workspace/settings'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/invites/:inviteId/revoke', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string; inviteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await revokeWorkspaceInviteForUser(session.user.id, params.workspaceId, params.inviteId))
  }),
})
