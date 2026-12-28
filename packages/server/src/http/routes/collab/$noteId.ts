import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'

export const endpoint = defineEndpoint('/api/collab/:noteId', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(async ({ request }) => {
    await requireSession(request.headers)
    return json({ error: 'Upgrade Required' }, { status: 426 })
  }),
})
