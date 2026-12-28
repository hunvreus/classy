import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, requireSession, withApiHandler } from '@/server/api'
import { listAdminAuditEvents } from '@/server/admin/service'

const searchSchema = z.object({
  q: z.string().optional(),
})

export const endpoint = defineEndpoint('/api/admin/audit-events', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const search = searchSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    return json({
      events: await listAdminAuditEvents(session.user, { query: search.q }),
    })
  }),
})
