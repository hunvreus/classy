import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, type ApiParamsContext, withApiHandler } from '@/server/api'
import { getAgentNoteState } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const markKindSchema = z.enum(['comment', 'provenance'])

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/state', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const url = new URL(request.url)
      const kinds = (url.searchParams.get('kinds') ?? '')
        .split(',')
        .map((kind) => kind.trim())
        .filter(Boolean)
        .flatMap((kind) => {
          const parsed = markKindSchema.safeParse(kind)
          return parsed.success ? [parsed.data] : []
        })

      return json(await getAgentNoteState(context, params.noteId, kinds))
    },
  ),
})
