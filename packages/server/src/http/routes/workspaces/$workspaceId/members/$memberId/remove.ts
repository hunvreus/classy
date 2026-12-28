import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { removeWorkspaceMemberForUser } from '@/server/workspace/settings'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/members/:memberId/remove', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string; memberId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const revokeDelegated = new URL(request.url).searchParams.get('revokeDelegated') === 'true'
    return json(await removeWorkspaceMemberForUser(session.user.id, params.workspaceId, params.memberId, revokeDelegated))
  }),
})
