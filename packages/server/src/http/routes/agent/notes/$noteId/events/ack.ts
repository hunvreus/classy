import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, type ApiParamsContext, withApiHandler } from '@/server/api'
import { ackAgentEvents, agentInstanceId } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const ackSchema = z.object({
  upToId: z.string().min(1).max(128),
})

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/events/ack', {
  POST: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const body = await parseJsonBody(request, ackSchema)
      return json(await ackAgentEvents(context, params.noteId, {
        instanceId: agentInstanceId(request),
        upToId: body.upToId,
      }))
    },
  ),
})
