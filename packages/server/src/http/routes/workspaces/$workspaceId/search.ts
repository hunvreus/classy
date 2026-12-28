import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { searchWorkspaceForUser } from '@/server/workspace/search'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/search', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const url = new URL(request.url)
    const query = url.searchParams.get('q')
    const limitParam = url.searchParams.get('limit')
    const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : null
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : null

    return json({
      items: await searchWorkspaceForUser(session.user.id, params.workspaceId, query, limit),
    })
  }),
})
