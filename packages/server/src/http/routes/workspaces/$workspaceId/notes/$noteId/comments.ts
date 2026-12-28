import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, noContent, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import {
  createCommentMessageForUser,
  createCommentThreadForUser,
  deleteCommentMessageForUser,
  listCommentThreadsForUser,
  resolveCommentThreadForUser,
  updateCommentMessageForUser,
} from '@/server/comments/service'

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

const updateMessageSchema = z.object({
  body: z.string().trim().min(1),
  messageId: z.string().min(1),
})

const resolveThreadSchema = z.object({
  resolved: z.boolean(),
  threadId: z.string().min(1),
})

const deleteMessageSchema = z.object({
  messageId: z.string().min(1),
})

type CommentsContext = ApiParamsContext<{ workspaceId: string; noteId: string }>

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/notes/:noteId/comments', {
  GET: withApiHandler<CommentsContext>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json({
      threads: await listCommentThreadsForUser(session.user.id, params.workspaceId, params.noteId),
    })
  }),
  POST: withApiHandler<CommentsContext>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, createThreadSchema.or(createMessageSchema))

    if ('threadId' in body) {
      const thread = await createCommentMessageForUser(session.user.id, params.workspaceId, params.noteId, body.threadId, body.body)
      publishCommentEvent(params.workspaceId, params.noteId)
      return json(thread, {
        status: 201,
      })
    }

    const thread = await createCommentThreadForUser(session.user.id, params.workspaceId, params.noteId, body)
    publishCommentEvent(params.workspaceId, params.noteId)
    return json(thread, {
      status: 201,
    })
  }),
  PATCH: withApiHandler<CommentsContext>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateMessageSchema.or(resolveThreadSchema))

    if ('resolved' in body) {
      await resolveCommentThreadForUser(session.user.id, params.workspaceId, params.noteId, body.threadId, body.resolved)
      publishCommentEvent(params.workspaceId, params.noteId)
      return noContent()
    }

    const thread = await updateCommentMessageForUser(session.user.id, params.workspaceId, params.noteId, body.messageId, body.body)
    publishCommentEvent(params.workspaceId, params.noteId)
    return json(thread)
  }),
  DELETE: withApiHandler<CommentsContext>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, deleteMessageSchema)
    const threadId = await deleteCommentMessageForUser(session.user.id, params.workspaceId, params.noteId, body.messageId)
    publishCommentEvent(params.workspaceId, params.noteId)

    return json({
      threadId,
    })
  }),
})

function publishCommentEvent(workspaceId: string, noteId: string) {
  publishWorkspaceEvent({
    type: 'comments.invalidate',
    noteId,
    workspaceId,
  })
}
