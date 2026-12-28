import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, noContent, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { ApiError } from '@/server/api-error'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import {
  getNoteForUser,
  moveNoteForUser,
  permanentlyDeleteNoteForUser,
  restoreNoteForUser,
  deleteNoteForUser,
  updateNoteContentForUser,
  updateNoteLocksForUser,
} from '@/server/workspace/note'

const updateNoteSchema = z.object({
  content: z.string().optional(),
  expectedContent: z.string().optional(),
  locked: z.boolean().optional(),
  parentFolderId: z.string().trim().min(1).nullable().optional(),
  trashed: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await getNoteForUser(session.user.id, params.noteId, params.workspaceId))
  }),
  DELETE: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    await permanentlyDeleteNoteForUser(session.user.id, params.noteId, params.workspaceId)
    publishWorkspaceEvent({
      type: 'entry.removed',
      entryType: 'note',
      id: params.noteId,
      workspaceId: params.workspaceId,
    })
    return noContent()
  }),
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string; noteId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateNoteSchema)

    if (body.trashed === true) {
      const note = await deleteNoteForUser(session.user.id, params.noteId, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entry.removed',
        entryType: 'note',
        id: params.noteId,
        workspaceId: params.workspaceId,
      })
      return json(note)
    }

    if (body.trashed === false) {
      const note = await restoreNoteForUser(session.user.id, params.noteId, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entry.restored',
        entryType: 'note',
        entry: note,
        workspaceId: params.workspaceId,
      })
      return json(note)
    }

    if ('parentFolderId' in body) {
      const note = await moveNoteForUser(session.user.id, params.noteId, body.parentFolderId ?? null, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entry.updated',
        entryType: 'note',
        entry: note,
        workspaceId: params.workspaceId,
      })
      return json(note)
    }

    if (typeof body.locked === 'boolean') {
      const note = await updateNoteLocksForUser(session.user.id, params.noteId, { locked: body.locked }, params.workspaceId)
      publishWorkspaceEvent({
        type: 'entry.updated',
        entryType: 'note',
        entry: note,
        workspaceId: params.workspaceId,
      })
      return json(note)
    }

    if (typeof body.content === 'string') {
      const note = await updateNoteContentForUser(session.user.id, params.noteId, body.content, params.workspaceId, body.expectedContent)
      return json(note)
    }

    // The schema requires at least one update field, and every valid field returns above.
    throw new ApiError(400, 'Invalid note update')
  }),
})
