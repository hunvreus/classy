import { defineEndpoint } from '@/server/http/endpoint'

import { ApiError, type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { isAgentRequest, requireAgentContext } from '@/server/agents/service'
import { resolveFileHrefForAgent, resolveFileHrefForNote } from '@/server/files/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/files/resolve', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const url = new URL(request.url)
    const noteId = url.searchParams.get('noteId')?.trim()
    const href = url.searchParams.get('href')?.trim()

    if (!noteId || !href) {
      throw new ApiError(400, 'noteId and href are required')
    }

    if (isAgentRequest(request)) {
      const context = await requireAgentContext(request)
      return json(await resolveFileHrefForAgent(context, params.workspaceId, noteId, href))
    }

    const session = await requireSession(request.headers)
    return json(await resolveFileHrefForNote(session.user.id, params.workspaceId, noteId, href))
  }),
})
