import { defineEndpoint } from '@/server/http/endpoint'

import { json, type ApiParamsContext, withApiHandler } from '@/server/api'
import { getAgentNote } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      return json(await getAgentNote(context, params.noteId))
    },
  ),
})
