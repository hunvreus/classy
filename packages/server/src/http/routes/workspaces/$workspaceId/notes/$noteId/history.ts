import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { listNoteHistoryForUser } from '@/server/workspace/note'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/history', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json({ history: await listNoteHistoryForUser(session.user.id, params.noteId, params.workspaceId) })
  }),
})
