import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { openCollabSession } from '@/server/collab/credentials'

export const endpoint = defineEndpoint('/api/collab/:noteId/session', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await openCollabSession(session.user, params.noteId))
  }),
})
