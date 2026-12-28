import { recordCompletion } from '@/server/agents/completion'
import { defineEndpoint } from '@/server/http/endpoint'
import { operationBodySchema } from '@/server/agents/requests'

import { json, parseJsonBody, type ApiParamsContext, withApiHandler } from '@/server/api'
import { applyAgentOps } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/ops', {
  POST: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const { baseToken, operations } = await parseJsonBody(request, operationBodySchema)
      const edits = operations.some((operation) => operation.type === 'rewrite.apply')
      const result = await applyAgentOps(context, params.noteId, { baseToken, operations })
      await recordCompletion(context, request, params.noteId, result.selection, edits ? 'Applied rewrite' : 'Updated comments')
      return json(result)
    },
  ),
})
