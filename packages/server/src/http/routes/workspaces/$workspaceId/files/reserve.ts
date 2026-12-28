import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { isAgentRequest, requireAgentContext } from '@/server/agents/service'
import { reserveFileForAgent, reserveFileForNote } from '@/server/files/service'

const reserveFileSchema = z.object({
  contentType: z.string().trim().nullable().optional(),
  fileName: z.string().trim().min(1),
  noteId: z.string().trim().min(1),
  size: z.number().int().positive(),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/files/reserve', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const body = await parseJsonBody(request, reserveFileSchema)
    if (isAgentRequest(request)) {
      const context = await requireAgentContext(request)
      return json(await reserveFileForAgent(context, {
        ...body,
        workspaceId: params.workspaceId,
      }))
    }

    const session = await requireSession(request.headers)
    return json(await reserveFileForNote(session.user.id, {
      ...body,
      workspaceId: params.workspaceId,
    }))
  }),
})
