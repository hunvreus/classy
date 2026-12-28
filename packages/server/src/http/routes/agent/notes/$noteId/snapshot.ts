import { defineEndpoint } from '@/server/http/endpoint'

import { json, type ApiParamsContext, withApiHandler } from '@/server/api'
import { getAgentNoteSnapshot } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/snapshot', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      return json(await getAgentNoteSnapshot(context, params.noteId, new URL(request.url).searchParams.get('version')))
    },
  ),
})
