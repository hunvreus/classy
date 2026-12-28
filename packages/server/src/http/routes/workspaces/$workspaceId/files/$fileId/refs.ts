import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { listFileRefsForUser } from '@/server/files/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/files/:fileId/refs', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; fileId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await listFileRefsForUser(session.user.id, params.workspaceId, params.fileId))
  }),
})
