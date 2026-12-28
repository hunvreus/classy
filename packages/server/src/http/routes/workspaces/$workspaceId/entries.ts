import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { getWorkspaceEntries } from '@/server/workspace/view'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/entries', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await getWorkspaceEntries(session.user.id, params.workspaceId))
  }),
})
