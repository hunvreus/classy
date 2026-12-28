import { eq, sql } from 'drizzle-orm'
import { db } from '@/db'
import { notes, refs } from '@/db/app-schema'
import { notifyFileChange } from '@/server/refs/indexing'
import * as live from '@/server/collab/invalidation'
import { expect, it, vi } from 'vitest'
import { newFileKey } from '@/server/files/objects'
import { listAgentNoteEvents } from '@/server/agents/events'
import { deleteFileForUser, renameFileForUser, restoreFileForUser } from '@/server/files/service'
import { reindexNoteRefs } from '@/server/refs/service'
import { deleteNoteForUser, restoreNoteForUser, updateNoteLocksForUser } from '@/server/workspace/note'
import { insertFile, insertMember, insertNote, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

async function noteWithFile(state: 'ready' | 'reserved' = 'ready') {
  const owner = await insertUser()
  const workspace = await insertWorkspace(owner.id)
  await insertMember(workspace.id, owner.id, 'owner')
  const fileId = crypto.randomUUID()
  await insertFile(workspace.id, {
    id: fileId, name: 'image.png', createdByUserId: owner.id, state, storageKey: newFileKey(workspace.id, fileId),
  })
  const note = await insertNote(workspace.id, { content: '![[image.png]] [[image.png]]' })
  await reindexNoteRefs(note)
  return { userId: owner.id, workspaceId: workspace.id, noteId: note.id, fileId }
}

describeDb('note change signals', () => {
  setupDbTests()

  it('leaves the note editable when live edits cannot be checkpointed', async () => {
    const { userId, workspaceId, noteId } = await noteWithFile()
    const checkpoint = vi.spyOn(live, 'checkpointCollabNotes').mockRejectedValue(new Error('Storage unavailable'))
    try {
      await expect(updateNoteLocksForUser(userId, noteId, { locked: true }, workspaceId)).rejects.toThrow('Storage unavailable')
      await expect(deleteNoteForUser(userId, noteId, workspaceId)).rejects.toThrow('Storage unavailable')
      expect(await db.query.notes.findFirst({ where: eq(notes.id, noteId) })).toMatchObject({ locked: false, deletedAt: null })
    } finally {
      checkpoint.mockRestore()
    }
  })

  it('rolls back link updates when a note cannot be moved to Trash', async () => {
    const { userId, workspaceId, noteId } = await noteWithFile()
    const target = await db.query.notes.findFirst({ where: eq(notes.id, noteId) })
    const outside = await insertNote(workspaceId, { name: 'Outside', content: '[[' + target!.name + ']]' })
    await reindexNoteRefs(outside)
    const incoming = () => db.query.refs.findFirst({ where: eq(refs.sourceNoteId, outside.id) })
    expect(await incoming()).toMatchObject({ targetId: noteId })
    await db.run(sql`create trigger fail_trash before update of deleted_at on notes
      begin select raise(abort, 'Simulated failure'); end`)
    try {
      await expect(deleteNoteForUser(userId, noteId, workspaceId)).rejects.toThrow()
    } finally {
      await db.run(sql`drop trigger fail_trash`)
    }
    expect(await incoming()).toMatchObject({ targetId: noteId })
    expect(await db.query.refs.findMany({ where: eq(refs.sourceNoteId, noteId) })).toHaveLength(2)
    expect((await listAgentNoteEvents(noteId, null)).events).toEqual([])
  })

  it('closes live note access on trash', async () => {
    const { userId, workspaceId, noteId } = await noteWithFile()
    const invalidate = vi.spyOn(live, 'invalidateCollabResourceAccess').mockResolvedValue(undefined)
    try {
      await deleteNoteForUser(userId, noteId, workspaceId)
      expect(invalidate).toHaveBeenCalledExactlyOnceWith({ workspaceId, resourceType: 'note', resourceId: noteId })
    } finally {
      invalidate.mockRestore()
    }
  })

  it('reports notification failure without turning a completed upload into a failed save', async () => {
    const unavailable = vi.spyOn(db, 'selectDistinct').mockImplementationOnce(() => { throw new Error('DB busy') })
    const warn = vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined)
    try {
      await expect(notifyFileChange('workspace', 'file')).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      unavailable.mockRestore()
      warn.mockRestore()
    }
  })

  it('reports lock transitions once and makes the trash signal available after restore', async () => {
    const { userId, workspaceId, noteId } = await noteWithFile()
    await updateNoteLocksForUser(userId, noteId, { locked: true }, workspaceId)
    await updateNoteLocksForUser(userId, noteId, { locked: true }, workspaceId)
    await updateNoteLocksForUser(userId, noteId, { locked: false }, workspaceId)
    await deleteNoteForUser(userId, noteId, workspaceId)
    await restoreNoteForUser(userId, noteId, workspaceId)
    const { events } = await listAgentNoteEvents(noteId, null)
    expect(events.map(({ type, data }) => ({ type, data }))).toEqual([
      { type: 'note.locked', data: { locked: true } },
      { type: 'note.locked', data: { locked: false } },
      { type: 'note.deleted', data: {} },
    ])
  })

  it('signals files once per referencing note without sending the asset name or waking unrelated notes', async () => {
    const { userId, workspaceId, noteId, fileId } = await noteWithFile()
    const other = await insertNote(workspaceId, { name: 'Elsewhere' })
    await deleteFileForUser(userId, workspaceId, fileId)
    await restoreFileForUser(userId, workspaceId, fileId)
    const { events } = await listAgentNoteEvents(noteId, null)
    expect(events.map(({ type, data }) => ({ type, data }))).toEqual([
      { type: 'files.changed', data: {} },
      { type: 'files.changed', data: {} },
    ])
    expect((await listAgentNoteEvents(other.id, null)).events).toEqual([])
  })

  it('signals text changes after an inactive source gets rewritten', async () => {
    const { userId, workspaceId, noteId, fileId } = await noteWithFile('reserved')
    await renameFileForUser(userId, fileId, 'featured', workspaceId)
    expect((await listAgentNoteEvents(noteId, null)).events.map(event => event.type)).toEqual(['text.settled'])
  })
})
