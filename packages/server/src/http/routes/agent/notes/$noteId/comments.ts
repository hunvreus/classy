import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, type ApiParamsContext, withApiHandler } from '@/server/api'
import { requireAgentContext, requireAgentNoteAccess } from '@/server/agents/service'
import {
  createCommentMessageForAgent,
  createCommentThreadForAgent,
  listCommentThreadsForAgent,
} from '@/server/comments/service'
import { publishWorkspaceEvent } from '@/server/workspace/events'

const createThreadSchema = z.object({
  anchorStart: z.string().min(1),
  anchorEnd: z.string().min(1),
  body: z.string().trim().min(1),
  createdText: z.string(),
})

const createMessageSchema = z.object({
  body: z.string().trim().min(1),
  threadId: z.string().min(1),
})

export const endpoint = defineEndpoint('/api/agent/notes/:noteId/comments', {
  GET: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const { note } = await requireAgentNoteAccess(context, params.noteId, 'view')
      return json({
        threads: await listCommentThreadsForAgent(context.agent.id, note.id),
      })
    },
  ),
  POST: withApiHandler<ApiParamsContext<{ noteId: string }>>(
    async ({ params, request }) => {
      const context = await requireAgentContext(request)
      const { note } = await requireAgentNoteAccess(context, params.noteId, 'comment')
      const body = await parseJsonBody(request, createThreadSchema.or(createMessageSchema))

      if ('threadId' in body) {
        const thread = await createCommentMessageForAgent(
          context.agent.id,
          note.id,
          body.threadId,
          body.body,
        )
        publishCommentEvent(note.workspaceId, note.id)
        return json(thread, { status: 201 })
      }

      const thread = await createCommentThreadForAgent(context.agent.id, note.id, body)
      publishCommentEvent(note.workspaceId, note.id)
      return json(thread, { status: 201 })
    },
  ),
})

function publishCommentEvent(workspaceId: string, noteId: string) {
  publishWorkspaceEvent({
    type: 'comments.invalidate',
    noteId,
    workspaceId,
  })
}
