import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'

import { db } from '@/db'
import { noteOutlines, notes } from '@/db/app-schema'
import { commitCheckpoint } from '@/server/collab/checkpoint'
import { createNoteForWorkspace } from '@/server/workspace/entry'
import { deleteNoteForUser, getNoteForUser, listNoteHistoryForUser } from '@/server/workspace/note'
import { searchWorkspaceForUser, searchWorkspaceHeadings, workspaceHeadings } from '@/server/workspace/search'
import { insertFolder, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('note queries', () => {
  setupDbTests()

  it('returns only headings from requested, visible, active notes in this workspace', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const hidden = await insertNote(workspace.id, { content: '# Hidden' })
    const other = await insertNote((await insertWorkspace(owner.id)).id, { content: '# Outside' })
    const trashed = await insertNote(workspace.id, { name: 'Deleted', content: '# Deleted' })
    await deleteNoteForUser(owner.id, trashed.id, workspace.id)
    const folder = await insertFolder(workspace.id)
    const shared = await insertNote(workspace.id, { parentFolderId: folder.id, content: 'Paragraph\n\n## **Hello**' })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'folder', resourceId: folder.id, accessLevel: 'view',
      granteeType: 'user', granteeId: guest.id, createdByUserId: owner.id,
    })
    const ids = [shared.id, hidden.id, other.id, trashed.id]
    expect(await workspaceHeadings(guest.id, workspace.id, ids)).toEqual([
      { id: shared.id, headings: [{ text: 'Hello', slug: 'hello', line: 3, level: 2 }] },
    ])
    const own = await workspaceHeadings(owner.id, workspace.id, ids)
    expect(own.map(row => row.id).sort()).toEqual([shared.id, hidden.id].sort())
    await expect(workspaceHeadings(owner.id, workspace.id, Array(100).fill(shared.id))).rejects.toMatchObject({ status: 400 })
    const search = (id: string, exclude: string | null = null) => searchWorkspaceHeadings(id, workspace.id, '', exclude)
    expect(await search(guest.id)).toEqual([{ id: shared.id, heading: { text: 'Hello', slug: 'hello', line: 3, level: 2 } }])
    expect(await search(guest.id, shared.id)).toEqual([])
    expect((await search(owner.id)).map(r => r.id).sort()).toEqual([shared.id, hidden.id].sort())
    expect(await searchWorkspaceHeadings(guest.id, workspace.id, 'hidden', null)).toEqual([])
  })

  it('ranks a later exact match before limiting results, including in a pre-index workspace', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    for (let i = 0; i < 33; i++) {
      await insertNote(workspace.id, { name: 'Document ' + i, content: '# Budget ' + i })
    }
    const older = await insertNote(workspace.id, {
      name: 'Report', updatedAt: '2020-01-01', content: '---\nx: 1\n---\n# **Budget**\n\n## État final\n## État final\n\n```\n# Hidden\n```',
    })
    const search = (q: string) => searchWorkspaceHeadings(owner.id, workspace.id, q, null)
    const hits = await search('BuDgEt')
    expect(hits).toHaveLength(12)
    expect(hits[0]).toEqual({ id: older.id, heading: { text: 'Budget', level: 1, line: 4, slug: 'budget' } })
    expect(await search('ÉTAT-final-1')).toEqual([
      { id: older.id, heading: { text: 'État final', level: 2, line: 7, slug: 'état-final-1' } },
    ])
    expect(await search('Hidden')).toEqual([])
    expect(await search('dget')).toHaveLength(12)
    expect(await db.select().from(noteOutlines).where(eq(noteOutlines.noteId, older.id))).toHaveLength(1)
  })

  it('updates the saved outline with the same checkpoint as the note, including removal', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const actor = { kind: 'user' as const, userId: owner.id }
    const note = await createNoteForWorkspace(workspace.id, null, '# Before', actor, 'create')
    const outline = () => db.query.noteOutlines.findFirst({ where: eq(noteOutlines.noteId, note.id) })
    expect(await outline()).toMatchObject({ headings: [{ text: 'Before' }] })
    const result = await commitCheckpoint({
      kind: 'rewrite', base: note, actor, content: '## After',
      replacements: [{ from: 0, to: 8, oldText: '# Before', newText: '## After' }],
    })
    if (!result?.changed) throw Error('Expected checkpoint')
    expect(await outline()).toMatchObject({ headings: [{ text: 'After' }] })
    await commitCheckpoint({
      kind: 'rewrite', base: result.next, actor, content: 'Body',
      replacements: [{ from: 0, to: 8, oldText: '## After', newText: 'Body' }],
    })
    expect(await outline()).toMatchObject({ headings: [] })
    expect(await searchWorkspaceHeadings(owner.id, workspace.id, '', null)).toEqual([])
  })

  it('searches member content but only visible titles and paths for a guest', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const hidden = await insertFolder(workspace.id, { name: 'Private' })
    const shared = await insertFolder(workspace.id, { name: 'Roadmap', parentFolderId: hidden.id })
    const visible = await insertNote(workspace.id, {
      name: 'Milestones', parentFolderId: shared.id, content: 'Saffron',
    })
    await insertNote(workspace.id, { name: 'Milestones hidden', parentFolderId: hidden.id })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'folder', resourceId: shared.id, accessLevel: 'view',
      granteeType: 'user', granteeId: guest.id, createdByUserId: owner.id,
    })
    const search = (userId: string, query: string, limit = 25) => searchWorkspaceForUser(userId, workspace.id, query, limit)
    const matches = await search(owner.id, 'saffron')
    expect(matches).toMatchObject([{ type: 'note', path: 'Private / Roadmap', item: { id: visible.id } }])
    expect(matches[0].item).not.toHaveProperty('content')
    expect(await search(guest.id, 'saffron')).toEqual([])
    expect(await search(guest.id, 'milestones')).toMatchObject([{ type: 'note', path: 'Roadmap', item: { id: visible.id } }])
    expect(await search(guest.id, 'private')).toEqual([])
    expect(await search(owner.id, 'milestones', 1)).toHaveLength(1)
    expect(await search(owner.id, '*')).toEqual([])
  })

  it('keeps the private parent of a directly shared note hidden in trash', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const parent = await insertFolder(workspace.id, { name: 'Private' })
    const note = await insertNote(workspace.id, { parentFolderId: parent.id })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id, accessLevel: 'full_access',
      granteeType: 'user', granteeId: guest.id, createdByUserId: owner.id,
    })
    const trashed = await deleteNoteForUser(guest.id, note.id, workspace.id)
    const read = (user: string) => getNoteForUser(user, note.id, workspace.id)
    expect(trashed?.parentFolderId).toBeNull()
    expect(await read(guest.id)).toMatchObject({ parentFolderId: null, permissions: { canDuplicate: false } })
    expect(await read(owner.id)).toMatchObject({ parentFolderId: parent.id })
  })

  it('marks a saved version as current or prepends a single unsaved revision without exposing email', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await createNoteForWorkspace(workspace.id, null, 'One', { kind: 'user', userId: owner.id }, 'create')
    const history = () => listNoteHistoryForUser(owner.id, note.id, workspace.id)
    const saved = await history()
    expect(saved).toMatchObject([{ current: true, actors: [{ kind: 'user', id: owner.id, email: null }] }])
    await db.update(notes).set({ content: 'Two' }).where(eq(notes.id, note.id))
    expect(await history()).toMatchObject([
      { current: true, content: 'Two', number: saved[0].number + 1 },
      { current: false, content: 'One', id: saved[0].id },
    ])
  })
})
