import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { listNoteActivityForUser } from '@/server/events/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/events', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await listNoteActivityForUser(session.user.id, params.workspaceId, params.noteId), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }),
})
