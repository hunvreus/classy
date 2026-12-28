import { eq } from 'drizzle-orm'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '@/db'
import { commentThreads } from '@/db/app-schema'
import { createPersonalAgentForUser } from '@/server/agents/service'
import {
  createCommentMessageForUser, createCommentThreadForUser, deleteCommentMessageForUser, listCommentThreadsForUser,
  resolveCommentThreadForAgent, resolveCommentThreadForUser, updateCommentMessageForUser,
} from '@/server/comments/service'
import { insertMember, insertNote, insertUser, insertWorkspace, now } from './helpers'
import { beforeWorkspaceWrite, describeDb, setupDbTests } from './permissions-helpers'

async function discussion() {
  const author = await insertUser({ name: 'Rae', handle: null })
  const workspace = await insertWorkspace(author.id)
  await insertMember(workspace.id, author.id, 'owner')
  const note = await insertNote(workspace.id)
  const scope = [author.id, workspace.id, note.id] as const
  const thread = await createCommentThreadForUser(...scope, {
    body: 'First', anchorStart: 'a', anchorEnd: 'b', createdText: 'Note',
  })
  return { scope, thread, author }
}

describeDb('comment authors and resolution', () => {
  setupDbTests()
  afterEach(() => { vi.restoreAllMocks() })

  it('reports real human authors and the separate identity of a connection that resolves a thread', async () => {
    const { scope, thread, author } = await discussion()
    const human = { id: author.id, name: author.name, kind: 'user', email: null }
    expect(thread.createdBy).toMatchObject(human)
    expect(thread.messages[0].user).toMatchObject(human)
    const { agent } = await createPersonalAgentForUser(author.id, { name: 'Review', expiresInDays: 7 })
    await resolveCommentThreadForAgent(agent.id, thread.noteId, thread.id, true)
    const [result] = await listCommentThreadsForUser(...scope)
    expect(result.resolvedBy).toMatchObject({ id: agent.id, kind: 'agent', name: 'Rae via API key' })
  })

  it('clears the previous agent attribution on reopen and a new human resolution', async () => {
    const { scope, thread, author } = await discussion()
    const { agent } = await createPersonalAgentForUser(author.id, { name: 'Review', expiresInDays: 7 })
    await resolveCommentThreadForAgent(agent.id, thread.noteId, thread.id, true)
    await resolveCommentThreadForUser(...scope, thread.id, false)
    const [reopened] = await listCommentThreadsForUser(...scope)
    expect(reopened.resolvedBy).toBeNull()
    await resolveCommentThreadForUser(...scope, thread.id, true)
    const [resolved] = await listCommentThreadsForUser(...scope)
    expect(resolved.resolvedBy).toMatchObject({ id: author.id, kind: 'user' })
  })

  it.each(['reply', 'edit', 'delete'])('refuses a late %s when another user resolves first', async action => {
    const { scope, thread, author } = await discussion()
    beforeWorkspaceWrite(() => db.update(commentThreads)
      .set({ resolvedAt: now, resolvedByUserId: author.id }).where(eq(commentThreads.id, thread.id)))
    const messageId = thread.messages[0].id
    const write = action === 'reply' ? createCommentMessageForUser(...scope, thread.id, 'Late')
      : action === 'edit' ? updateCommentMessageForUser(...scope, messageId, 'Late')
      : deleteCommentMessageForUser(...scope, messageId)
    await expect(write).rejects.toMatchObject({ status: 404 })
    const [saved] = await listCommentThreadsForUser(...scope)
    expect(saved.messages.map(message => message.body)).toEqual(['First'])
  })
})
