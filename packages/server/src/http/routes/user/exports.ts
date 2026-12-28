import { defineEndpoint } from '@/server/http/endpoint'

import { json, requireSession, withApiHandler } from '@/server/api'
import { listExportsForUser } from '@/server/exports/service'

export const endpoint = defineEndpoint('/api/user/exports', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json({
      exports: await listExportsForUser(session.user.id),
    })
  }),
})
