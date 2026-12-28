import { defineEndpoint } from '@/server/http/endpoint'

import { type ApiParamsContext, json, requireSession, withApiHandler } from '@/server/api'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { duplicateNoteForUser } from '@/server/workspace/note'

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/duplicate', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const note = await duplicateNoteForUser(session.user.id, params.noteId, params.workspaceId)
    publishWorkspaceEvent({
      type: 'entry.created',
      entryType: 'note',
      entry: note,
      workspaceId: params.workspaceId,
    })
    return json(note, { status: 201 })
  }),
})
