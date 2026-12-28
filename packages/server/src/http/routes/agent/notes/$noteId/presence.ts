import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, type ApiParamsContext, withApiHandler } from '@/server/api'
import { agentInstanceId, updateAgentPresence } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const presenceSchema = z.object({
  selection: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(['reading', 'thinking', 'commenting', 'editing', 'waiting', 'completed', 'error']),
  summary: z.string().trim().min(1).nullable().optional(),
})

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/presence', {
  POST: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const body = await parseJsonBody(request, presenceSchema)

      return json(await updateAgentPresence(context, params.noteId, {
        instanceId: agentInstanceId(request),
        selection: body.selection ?? null,
        status: body.status,
        summary: body.summary ?? null,
      }))
    },
  ),
})
