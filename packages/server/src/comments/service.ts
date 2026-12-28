import type { Transaction } from '@/db/operations'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { insertBatches } from '@/db/lists'
import { db } from '@/db'
import { commentMessages, commentThreads, jobs } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { agentActorRef, actingUserRef, type ActorRef, userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { assertResourceWorkspace } from '@/server/workspace/metadata'
import { requireNotePermission } from '@/server/workspace/permissions'
import { listNoteThreads, messageOrder, requireThread } from './threads'
import { deliveryJob } from '@/server/notifications/queue'

async function insertMessage(tx: Transaction, message: typeof commentMessages.$inferInsert) {
  const handles = new Set<string>()
  for (const match of message.body.matchAll(/(?:^|\s)@([a-z0-9_-]+)(?=$|[\s.,!?;:)\]])/gi)) {
    handles.add(match[1].toLowerCase())
    if (handles.size === 25) break
  }
  const mentions = handles.size ? await tx.select({ id: user.id }).from(user).where(inArray(user.handle, [...handles])) : []
  const mentioned = new Set(mentions.map(row => row.id))
  const previous = await tx.selectDistinct({ id: commentMessages.userId }).from(commentMessages)
    .where(eq(commentMessages.threadId, message.threadId))
  const recipients = new Set([...mentioned, ...previous.map(row => row.id)])

  await tx.insert(commentMessages).values(message)
  const rows = [...recipients].flatMap(id => !id || id === message.userId ? [] : [
    deliveryJob({ kind: 'comment', messageId: message.id, userId: id, mention: mentioned.has(id) }),
  ])
  for (const batch of insertBatches(jobs, rows)) await tx.insert(jobs).values(batch)
}

type CreateThreadInput = {
  anchorStart: string
  anchorEnd: string
  body: string
  createdText: string
}

/**
 * Lists comment threads for a note visible to the current user.
 * Side effects: none. Throws when the note is unavailable to the user/workspace.
 */
export async function listCommentThreadsForUser(userId: string, workspaceId: string, noteId: string) {
  const { note } = await requireNotePermission(userId, noteId, 'view')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')

  return listNoteThreads(userActorRef(userId), note.id)
}

/**
 * Lists comment threads for an already-authorized agent request.
 * Side effects: none.
 */
export async function listCommentThreadsForAgent(agentId: string, noteId: string) {
  return listNoteThreads(agentActorRef(agentId), noteId)
}

/**
 * Creates a new thread and first message at an existing note anchor.
 * Side effects: inserts one thread and one message.
 */
export async function createCommentThreadForUser(
  userId: string,
  workspaceId: string,
  noteId: string,
  input: CreateThreadInput,
) {
  const { note } = await requireNotePermission(userId, noteId, 'comment')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')

  return createThread(actingUserRef(userId), note.id, input)
}

export function createCommentThreadForAgent(agentId: string, noteId: string, input: CreateThreadInput) {
  return createThread(agentActorRef(agentId), noteId, input)
}

function authorIds(actor: ActorRef) {
  return {
    userId: actor.kind === 'user' ? actor.userId : null,
    agentId: actor.kind === 'agent' ? actor.agentId : null,
  }
}

async function createThread(actor: ActorRef, noteId: string, input: CreateThreadInput) {
  const body = normalizeCommentBody(input.body)
  const now = new Date().toISOString()
  const threadId = crypto.randomUUID()
  const author = authorIds(actor)
  await db.transaction(async tx => {
    await tx.insert(commentThreads).values({
      id: threadId,
      noteId,
      anchorStart: input.anchorStart,
      anchorEnd: input.anchorEnd,
      createdText: input.createdText,
      createdByUserId: author.userId,
      createdByAgentId: author.agentId,
      createdAt: now,
      updatedAt: now,
    })
    await insertMessage(tx, {
      id: crypto.randomUUID(), threadId, ...author, body, createdAt: now, updatedAt: now,
    })
  })
  return requireThread(actor, threadId)
}

export async function createCommentMessageForUser(
  userId: string, workspaceId: string, noteId: string, threadId: string, body: string,
) {
  const { note } = await requireNotePermission(userId, noteId, 'comment')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
  return reply(actingUserRef(userId), note.id, threadId, body)
}

export function createCommentMessageForAgent(agentId: string, noteId: string, threadId: string, body: string) {
  return reply(agentActorRef(agentId), noteId, threadId, body)
}

export function createCommentReplyForAgent(
  agentId: string, noteId: string, threadId: string, body: string, input: { resolve?: boolean } = {},
) {
  return reply(agentActorRef(agentId), noteId, threadId, body, input.resolve)
}

function resolution(actor: ActorRef, at: string | null) {
  return {
    resolvedAt: at,
    resolvedByUserId: at && actor.kind === 'user' ? actor.userId : null,
    resolvedByAgentId: at && actor.kind === 'agent' ? actor.agentId : null,
  }
}

async function reply(actor: ActorRef, noteId: string, threadId: string, text: string, resolve = false) {
  const body = normalizeCommentBody(text)
  await db.transaction(async tx => {
    const thread = await tx.query.commentThreads.findFirst({
      columns: { id: true },
      where: and(eq(commentThreads.id, threadId), eq(commentThreads.noteId, noteId), isNull(commentThreads.resolvedAt)),
    })
    if (!thread) throw new ApiError(404, 'Comment thread not found')
    const now = new Date().toISOString()
    await insertMessage(tx, {
      id: crypto.randomUUID(), threadId, ...authorIds(actor), body, createdAt: now, updatedAt: now,
    })
    await tx.update(commentThreads)
      .set({ updatedAt: now, ...(resolve && resolution(actor, now)) })
      .where(eq(commentThreads.id, threadId))
  })
  return requireThread(actor, threadId)
}

export async function resolveCommentThreadForUser(
  userId: string, workspaceId: string, noteId: string, threadId: string, resolved: boolean,
) {
  const { note } = await requireNotePermission(userId, noteId, 'comment')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
  return setResolution(actingUserRef(userId), note.id, threadId, resolved)
}

export function resolveCommentThreadForAgent(agentId: string, noteId: string, threadId: string, resolved: boolean) {
  return setResolution(agentActorRef(agentId), noteId, threadId, resolved)
}

async function setResolution(actor: ActorRef, noteId: string, threadId: string, resolved: boolean) {
  const now = new Date().toISOString()
  const [thread] = await db.update(commentThreads)
    .set({ updatedAt: now, ...resolution(actor, resolved ? now : null) })
    .where(and(
      eq(commentThreads.id, threadId),
      eq(commentThreads.noteId, noteId),
      resolved ? isNull(commentThreads.resolvedAt) : undefined,
    ))
    .returning({ id: commentThreads.id })
  if (!thread) throw new ApiError(404, 'Comment thread not found')
}

/**
 * Updates a comment message owned by the current user.
 * Side effects: updates message body and parent thread timestamp.
 */
export async function updateCommentMessageForUser(
  userId: string,
  workspaceId: string,
  noteId: string,
  messageId: string,
  body: string,
) {
  const { note } = await requireNotePermission(userId, noteId, 'comment')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')

  const normalizedBody = normalizeCommentBody(body)
  const threadId = await db.transaction(async tx => {
    const target = await requireOwnedMessage(tx, userId, note.id, messageId, 'edit')
    const now = new Date().toISOString()
    await tx
      .update(commentMessages)
      .set({ body: normalizedBody, updatedAt: now })
      .where(eq(commentMessages.id, target.id))
    await touchThread(tx, target.threadId, now)
    return target.threadId
  })

  return requireThread(userActorRef(userId), threadId)
}

/**
 * Deletes a comment message owned by the current user.
 * If the first message is deleted, the whole thread is deleted.
 * Side effects: deletes one message or the whole thread.
 */
export async function deleteCommentMessageForUser(
  userId: string,
  workspaceId: string,
  noteId: string,
  messageId: string,
) {
  const { note } = await requireNotePermission(userId, noteId, 'comment')
  assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')

  return db.transaction(async tx => {
    const target = await requireOwnedMessage(tx, userId, note.id, messageId, 'delete')
    const first = await tx
      .select({ id: commentMessages.id })
      .from(commentMessages)
      .where(eq(commentMessages.threadId, target.threadId))
      .orderBy(...messageOrder)
      .limit(1)

    if (first[0]?.id === target.id) {
      await tx.delete(commentThreads).where(eq(commentThreads.id, target.threadId))
    } else {
      await tx.delete(commentMessages).where(eq(commentMessages.id, target.id))
      await touchThread(tx, target.threadId, new Date().toISOString())
    }
    return target.threadId
  })
}

function normalizeCommentBody(value: string) {
  const body = value.trim()
  if (!body) {
    throw new ApiError(400, 'Comment is required')
  }

  return body
}

async function requireOwnedMessage(tx: Transaction, userId: string, noteId: string, messageId: string, action: 'delete' | 'edit') {
  const message = await tx
    .select({
      id: commentMessages.id,
      threadId: commentMessages.threadId,
      userId: commentMessages.userId,
    })
    .from(commentMessages)
    .innerJoin(commentThreads, eq(commentThreads.id, commentMessages.threadId))
    .where(and(eq(commentMessages.id, messageId), eq(commentThreads.noteId, noteId), isNull(commentThreads.resolvedAt)))
    .limit(1)

  const target = message[0]
  if (!target) {
    throw new ApiError(404, 'Comment not found')
  }
  if (target.userId !== userId) {
    throw new ApiError(403, `You can only ${action} your own comments`)
  }

  return target
}

async function touchThread(tx: Transaction, threadId: string, updatedAt: string) {
  await tx.update(commentThreads).set({ updatedAt }).where(eq(commentThreads.id, threadId))
}
