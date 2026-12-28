import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { noContent, parseJsonBody, requireSession, withApiHandler, type ApiParamsContext } from '@/server/api'
import { setWorkspaceSuspended } from '@/server/admin/suspension'

const bodySchema = z.object({
  reason: z.string().trim().max(500).nullable().optional(),
  suspended: z.boolean(),
})

export const endpoint = defineEndpoint('/api/admin/workspaces/:workspaceId/suspension', {
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, bodySchema)
    await setWorkspaceSuspended(session.user, params.workspaceId, body, {
      ipAddress: request.headers.get('x-forwarded-for'),
      userAgent: request.headers.get('user-agent'),
    })
    return noContent()
  }),
})
