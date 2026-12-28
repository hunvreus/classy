import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { getTrashedFileForUser } from '@/server/files/service'
import { listTrashForUser } from '@/server/workspace/trash'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/trash', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const fileId = new URL(request.url).searchParams.get('fileId')
    if (fileId !== null) return json(await getTrashedFileForUser(session.user.id, params.workspaceId, fileId))
    return json({ items: await listTrashForUser(session.user.id, params.workspaceId) })
  }),
})
