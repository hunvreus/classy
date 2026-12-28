import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { createNoteForUser } from '@/server/workspace/note'
import { publishWorkspaceEvent } from '@/server/workspace/events'

const createNoteBodySchema = z.object({
  parentFolderId: z.string().trim().min(1).nullable().optional().transform((value) => value ?? null),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const { parentFolderId } = await parseJsonBody(request, createNoteBodySchema)
    const note = await createNoteForUser(session.user.id, parentFolderId, params.workspaceId)

    publishWorkspaceEvent({
      type: 'entry.created',
      entryType: 'note',
      entry: note,
      workspaceId: params.workspaceId,
    })
    return json(note, { status: 201 })
  }),
})
