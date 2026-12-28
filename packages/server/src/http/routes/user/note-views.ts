import { z } from 'zod'
import { readViewPreference, setViewPreference } from '@/server/workspace/note-views'
import { defineEndpoint } from '@/server/http/endpoint'
import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'

export const endpoint = defineEndpoint('/api/user/note-views', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json(await readViewPreference(session.user.id), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }),
  PATCH: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const { enabled } = await parseJsonBody(request, z.object({ enabled: z.boolean() }).strict())
    return json(await setViewPreference(session.user.id, enabled))
  }),
})
