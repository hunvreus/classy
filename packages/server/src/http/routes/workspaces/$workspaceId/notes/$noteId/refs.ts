import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { listNoteRefsForUser } from '@/server/refs/service'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/refs', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await listNoteRefsForUser(session.user.id, params.workspaceId, params.noteId))
  }),
})
