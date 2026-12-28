import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, withApiHandler } from '@/server/api'
import { recheckAgentStream, requireAgentContext, requireAgentNoteAccess } from '@/server/agents/service'
import { createAgentNoteEventStream } from '@/server/agents/sse'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/events/stream', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      await requireAgentNoteAccess(context, params.noteId, 'view')
      const stream = createAgentNoteEventStream(params.noteId, request, () => recheckAgentStream(context, params.noteId))
      return new Response(stream, {
        headers: {
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'Content-Type': 'text/event-stream',
        },
      })
    },
  ),
})
