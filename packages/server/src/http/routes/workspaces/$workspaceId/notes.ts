import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { openCollabSession } from '@/server/collab/credentials'
import { createNoteForUser } from '@/server/workspace/note'
import { publishWorkspaceEvent } from '@/server/workspace/events'

const createNoteBodySchema = z.object({
  includeSession: z.boolean().optional(),
  parentFolderId: z.string().trim().min(1).nullable().optional().transform((value) => value ?? null),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes', {
  POST: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const { parentFolderId, includeSession } = await parseJsonBody(request, createNoteBodySchema)
    const note = await createNoteForUser(session.user.id, parentFolderId, params.workspaceId)

    publishWorkspaceEvent({
      type: 'entry.created',
      entryType: 'note',
      entry: note,
      workspaceId: params.workspaceId,
    })
    // The note is already committed. If preparing the optional session fails
    // the client must open it normally, never retry creation.
    const opening = includeSession ? await openCollabSession(session.user, note.id).catch(() => undefined) : undefined
    return json(opening ? { ...note, session: opening } : note, {
      status: 201, headers: { 'Cache-Control': 'private, no-store' },
    })
  }),
})
