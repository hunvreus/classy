import { recordCompletion } from '@/server/agents/completion'
import { defineEndpoint } from '@/server/http/endpoint'
import { editBodySchema } from '@/server/agents/requests'

import { json, parseJsonBody, type ApiParamsContext, withApiHandler } from '@/server/api'
import { applyAgentEdits } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/edits', {
  POST: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const body = await parseJsonBody(request, editBodySchema)
      const url = new URL(request.url)
      const dryRun = url.searchParams.get('dryRun') === '1' || url.searchParams.get('validate') === '1'
      const result = await applyAgentEdits(context, params.noteId, {
        baseToken: body.baseToken,
        dryRun,
        operations: body.operations,
        returnMinimal: url.searchParams.get('return') === 'minimal',
      })
      if (!dryRun) {
        await recordCompletion(context, request, params.noteId, result.selection, 'Applied edits')
      }

      return json(result)
    },
  ),
})
