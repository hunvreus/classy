import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, requireSession, withApiHandler } from '@/server/api'
import { listAdminUsers } from '@/server/admin/service'

const searchSchema = z.object({
  q: z.string().optional(),
})

export const endpoint = defineEndpoint('/api/admin/users', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const search = searchSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    return json({
      users: await listAdminUsers(session.user, { query: search.q }),
    })
  }),
})
