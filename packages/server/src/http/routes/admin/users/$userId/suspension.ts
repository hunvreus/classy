import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { noContent, parseJsonBody, requireSession, withApiHandler, type ApiParamsContext } from '@/server/api'
import { setUserSuspended } from '@/server/admin/suspension'

const bodySchema = z.object({
  reason: z.string().trim().max(500).nullable().optional(),
  suspendDefaultWorkspace: z.boolean().optional(),
  suspended: z.boolean(),
})

export const endpoint = defineEndpoint('/api/admin/users/:userId/suspension', {
  PATCH: withApiHandler<ApiParamsContext<{ userId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, bodySchema)
    await setUserSuspended(session.user, params.userId, body, {
      ipAddress: request.headers.get('x-forwarded-for'),
      userAgent: request.headers.get('user-agent'),
    })
    return noContent()
  }),
})
