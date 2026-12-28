import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { defineEndpoint } from '@/server/http/endpoint'
import { searchWorkspaceHeadings, workspaceHeadings } from '@/server/workspace/search'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/headings', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const query = new URL(request.url).searchParams
    const term = query.get('q')
    const items = term === null
      ? await workspaceHeadings(session.user.id, params.workspaceId, query.getAll('noteId'))
      : await searchWorkspaceHeadings(session.user.id, params.workspaceId, term, query.get('exclude'))
    return json({ items })
  }),
})
