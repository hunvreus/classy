import { eq, sql, type SQL } from 'drizzle-orm'

import { db } from '@/db'
import { agents, commentMessages, commentThreads } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { inList } from '@/db/lists'
import type { ActorRef } from '@/server/actors'
import { connectionDisplayName } from '@/server/agents/display-name'
import { ApiError } from '@/server/api-error'

type Thread = typeof commentThreads.$inferSelect
type Message = typeof commentMessages.$inferSelect

// A creator, a resolver and the authors of replies may all be different.
// Resolve them once per request, keeping people and connections separate.
async function authors(threads: Thread[], messages: Message[]) {
  const people = new Set<string>()
  const connections = new Set<string>()
  for (const thread of threads) {
    if (thread.createdByUserId) people.add(thread.createdByUserId)
    if (thread.resolvedByUserId) people.add(thread.resolvedByUserId)
    if (thread.createdByAgentId) connections.add(thread.createdByAgentId)
    if (thread.resolvedByAgentId) connections.add(thread.resolvedByAgentId)
  }
  for (const message of messages) {
    if (message.userId) people.add(message.userId)
    if (message.agentId) connections.add(message.agentId)
  }
  const [users, clients] = await Promise.all([
    people.size ? db.select({ id: user.id, name: user.name, handle: user.handle, image: user.image })
      .from(user).where(inList(user.id, [...people])) : [],
    connections.size ? db.select({ id: agents.id, name: connectionDisplayName })
      .from(agents).where(inList(agents.id, [...connections])) : [],
  ])
  const usersById = new Map(users.map(row => [row.id, row]))
  const agentNames = new Map(clients.map(row => [row.id, row.name]))
  return (userId: string | null, agentId: string | null) => {
    if (agentId) return {
      kind: 'agent' as const, id: agentId, name: agentNames.get(agentId) ?? null,
      handle: null, image: null, email: null,
    }
    const author = userId ? usersById.get(userId) : undefined
    return {
      kind: 'user' as const, id: author?.id ?? '', name: author?.name ?? null,
      handle: author?.handle ?? null, image: author?.image ?? null, email: null,
    }
  }
}

// Use the insertion order to distinguish the root from replies in the same millisecond.
export const messageOrder = [commentMessages.createdAt, sql`${commentMessages}.rowid`]

async function readThreads(viewer: ActorRef, where: SQL) {
  const threads = await db.select().from(commentThreads).where(where).orderBy(commentThreads.createdAt)
  if (!threads.length) return []

  const messages = await db.select().from(commentMessages)
    .where(inList(commentMessages.threadId, threads.map(thread => thread.id)))
    .orderBy(...messageOrder)
  const author = await authors(threads, messages)
  const byThread = new Map<string, Message[]>()
  for (const message of messages) {
    const list = byThread.get(message.threadId)
    if (list) list.push(message)
    else byThread.set(message.threadId, [message])
  }

  return threads.map(thread => ({
    id: thread.id,
    noteId: thread.noteId,
    anchorStart: thread.anchorStart,
    anchorEnd: thread.anchorEnd,
    createdText: thread.createdText,
    resolvedAt: thread.resolvedAt,
    resolvedByUserId: thread.resolvedByUserId,
    resolvedBy: thread.resolvedAt && (thread.resolvedByUserId || thread.resolvedByAgentId)
      ? author(thread.resolvedByUserId, thread.resolvedByUserId ? null : thread.resolvedByAgentId)
      : null,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    createdBy: author(thread.createdByUserId, thread.createdByAgentId),
    messages: (byThread.get(thread.id) ?? []).map(message => ({
      id: message.id,
      threadId: thread.id,
      body: message.body,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
      canManage: viewer.kind === 'agent' ? message.agentId === viewer.agentId : message.userId === viewer.userId,
      user: author(message.userId, message.agentId),
    })),
  }))
}

export function listNoteThreads(viewer: ActorRef, noteId: string) {
  return readThreads(viewer, eq(commentThreads.noteId, noteId))
}

export async function requireThread(viewer: ActorRef, threadId: string) {
  const [thread] = await readThreads(viewer, eq(commentThreads.id, threadId))
  if (!thread) throw new ApiError(404, 'Comment thread not found')
  return thread
}
