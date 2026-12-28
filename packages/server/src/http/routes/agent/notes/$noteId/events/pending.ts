import { defineEndpoint } from '@/server/http/endpoint'

import { json, type ApiParamsContext, withApiHandler } from '@/server/api'
import { listAgentPendingEvents } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/events/pending', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const url = new URL(request.url)
      return json(await listAgentPendingEvents(context, params.noteId, url.searchParams.get('after')))
    },
  ),
})
