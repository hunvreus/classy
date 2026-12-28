import type { CommentDraft, CommentMessage, CommentThread, WorkspaceUser } from '@/lib/workspace/types'
import {
  createCommentMessage, createCommentThread, deleteCommentMessage, reopenCommentThread,
  resolveCommentThread, updateCommentMessage,
} from '@/lib/comments/api'

export type CommentChange =
  | { kind: 'create'; body: string; draft: CommentDraft }
  | { kind: 'reply'; body: string; threadId: string }
  | { kind: 'edit'; body: string; messageId: string }
  | { kind: 'delete'; messageId: string }
  | { kind: 'resolve'; threadId: string; resolved: boolean }

export type Submission = {
  change: CommentChange
  noteId: string
  workspaceId: string
  user: WorkspaceUser
  clientId: string
  now: string
}

export async function sendChange({ change, workspaceId, noteId }: Submission): Promise<CommentThread | undefined> {
  switch (change.kind) {
    case 'create':
      return createCommentThread(workspaceId, noteId, { ...change.draft, body: change.body })
    case 'reply':
      return createCommentMessage(workspaceId, noteId, change.threadId, change.body)
    case 'edit':
      return updateCommentMessage(workspaceId, noteId, change.messageId, change.body)
    case 'delete':
      await deleteCommentMessage(workspaceId, noteId, change.messageId)
      return
    case 'resolve':
      await (change.resolved ? resolveCommentThread : reopenCommentThread)(workspaceId, noteId, change.threadId)
  }
}

function pendingMessage(input: Submission, threadId: string, body: string): CommentMessage {
  const { user, clientId, now } = input
  return {
    clientId, id: clientId, threadId, user, body: body.trim(), canManage: false,
    createdAt: now, updatedAt: now,
  }
}

// Project pending edits over the most recent server response. A failed write
// disappears from the projection without reverting anyone else's changes.
export function applyChange(threads: CommentThread[], input: Submission): CommentThread[] {
  const { change, clientId, noteId, now, user } = input
  switch (change.kind) {
    case 'create':
      if (threads.some(thread => thread.clientId === clientId)) return threads
      return [...threads, {
        clientId, id: clientId, noteId, createdBy: user, createdAt: now, updatedAt: now,
        anchorStart: change.draft.anchorStart, anchorEnd: change.draft.anchorEnd,
        createdText: change.draft.selectedText, resolvedAt: null, resolvedBy: null, resolvedByUserId: null,
        messages: [pendingMessage(input, clientId, change.body)],
      }]
    case 'reply':
      return threads.map(thread => thread.id === change.threadId && !thread.messages.some(m => m.clientId === clientId)
        ? { ...thread, updatedAt: now, messages: [...thread.messages, pendingMessage(input, thread.id, change.body)] }
        : thread)
    case 'resolve':
      return threads.map(thread => thread.id === change.threadId ? {
        ...thread, updatedAt: now,
        resolvedBy: change.resolved ? user : null,
        resolvedAt: change.resolved ? now : null,
        resolvedByUserId: change.resolved ? user.id : null,
      } : thread)
    case 'edit':
    case 'delete':
      return threads.flatMap(thread => {
        const index = thread.messages.findIndex(message => message.id === change.messageId)
        if (index < 0) return thread
        if (change.kind === 'delete' && index === 0) return []
        const messages = [...thread.messages]
        if (change.kind === 'delete') messages.splice(index, 1)
        else messages[index] = { ...messages[index], body: change.body.trim(), updatedAt: now }
        return { ...thread, messages, updatedAt: now }
      })
  }
}

export function commitChange(threads: CommentThread[], input: Submission, saved?: CommentThread) {
  if (!saved) return applyChange(threads, input)
  const previous = threads.find(thread => thread.id === saved.id)
  if (previous && previous.updatedAt > saved.updatedAt) return threads
  const next = input.change.kind === 'create' ? { ...saved, clientId: input.clientId } : saved
  return previous
    ? threads.map(thread => thread.id === saved.id ? next : thread)
    : [...threads, next]
}

export function preserveCommentClientIds(previous: unknown, next: unknown) {
  if (!Array.isArray(previous) || !Array.isArray(next)) return next
  const old = new Map((previous as CommentThread[]).map(thread => [thread.id, thread]))
  return (next as CommentThread[]).map(thread => {
    const before = old.get(thread.id)
    if (!before) return thread
    const ids = new Map(before.messages.map(message => [message.id, message.clientId]))
    return {
      ...thread, clientId: before.clientId ?? thread.clientId,
      messages: thread.messages.map(message => ({
        ...message, clientId: ids.get(message.id) ?? message.clientId,
      })),
    }
  })
}
