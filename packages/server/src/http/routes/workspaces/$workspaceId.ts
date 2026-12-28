import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { deleteWorkspaceForUser } from '@/server/workspace/settings'
import { getWorkspaceMetadata } from '@/server/workspace/view'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await getWorkspaceMetadata(session.user.id, params.workspaceId))
  }),
  DELETE: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await deleteWorkspaceForUser(session.user.id, params.workspaceId))
  }),
})
