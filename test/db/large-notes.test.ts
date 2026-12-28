import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'

import { db } from '@/db'
import { commentMessages, commentThreads, refs } from '@/db/app-schema'
import { insertBatches } from '@/db/lists'
import { listCommentThreadsForUser } from '@/server/comments/service'
import { userActorRef } from '@/server/actors'
import { reindexNoteRefs, reconcileTargetRefs } from '@/server/refs/service'
import { uploadWorkspaceFilesForUser } from '@/server/uploads/service'
import { id, insertMember, insertNote, insertUser, insertWorkspace, now } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('notes exceeding the D1 parameter limit', () => {
  setupDbTests()

  it('includes every thread and reply beyond the first hundred', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const threads = Array.from({ length: 110 }, () => ({
      id: id('thread'), noteId: note.id, anchorStart: 'a', anchorEnd: 'b', createdText: 'Note',
      createdByUserId: owner.id, createdAt: now, updatedAt: now,
    }))
    const messages = threads.map(thread => ({
      id: id('message'), threadId: thread.id, userId: owner.id, body: thread.id, createdAt: now, updatedAt: now,
    }))
    for (const batch of insertBatches(commentThreads, threads)) await db.insert(commentThreads).values(batch)
    for (const batch of insertBatches(commentMessages, messages)) await db.insert(commentMessages).values(batch)
    const result = await listCommentThreadsForUser(owner.id, workspace.id, note.id)
    expect(result).toHaveLength(threads.length)
    expect(result.every(thread => thread.messages[0]?.body === thread.id)).toBe(true)
  })

  it('resolves every occurrence when a frequently referenced note appears', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    // The matching source follows a full page of a different link kind.
    await reindexNoteRefs(await insertNote(workspace.id, { name: 'Prior', content: '![[Other.png]]\n'.repeat(1024) }))
    const source = await insertNote(workspace.id, { content: '[[Target]]\n'.repeat(110) + '[[Later]]' })
    await reindexNoteRefs(source)
    const target = await insertNote(workspace.id, { name: 'Target' })
    await reconcileTargetRefs({ workspaceId: workspace.id, actor: userActorRef(owner.id), aliases: [target.name] })
    const updated = await db.query.refs.findMany({ where: eq(refs.targetId, target.id) })
    expect(updated).toHaveLength(110)

    const upload = await uploadWorkspaceFilesForUser(owner.id, {
      workspaceId: workspace.id, files: [new File(['# Later'], 'Later.md')],
    })
    const later = await db.query.refs.findFirst({ where: eq(refs.targetId, upload.created[0].id) })
    expect(later?.sourceNoteId).toBe(source.id)
  })
})
