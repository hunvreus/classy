import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'

import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { members, notes, noteViews, visits } from '@/db/app-schema'
import { listNoteActivityForUser, recordEvent } from '@/server/events/service'
import { cleanupNoteViews, readViewPreference, recentMemberViews, recordMemberView, setViewPreference } from '@/server/workspace/note-views'
import { recordVisitForUser } from '@/server/workspace/visit'
import { insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

async function setupNote() {
  const owner = await insertUser()
  const member = await insertUser({ image: '/test-avatar.png' })
  const workspace = await insertWorkspace(owner.id)
  await insertMember(workspace.id, owner.id, 'owner')
  await insertMember(workspace.id, member.id)
  const note = await insertNote(workspace.id)
  return { owner, member, workspace, note }
}

describeDb('recent note viewers', () => {
  setupDbTests()

  it('labels Desktop activity even before the user has filled out their name', async () => {
    const { owner, member, workspace, note } = await setupNote()
    await db.update(user).set({ name: '' }).where(eq(user.id, member.id))
    await recordEvent({
      type: 'note.renamed', workspaceId: workspace.id,
      actor: { kind: 'user', userId: member.id, desktop: true },
      resource: { type: 'note', id: note.id },
    })
    const activity = await listNoteActivityForUser(owner.id, workspace.id, note.id)
    expect(activity.events[0].actor).toMatchObject({ name: 'Desktop', email: null })
  })

  it('keeps private recents independent from opt-out and never backfills old visits', async () => {
    const { owner, member, workspace, note } = await setupNote()
    const activity = () => listNoteActivityForUser(owner.id, workspace.id, note.id)
    const visit = () => recordVisitForUser(member.id, workspace.id, 'note', note.id)
    await visit()
    expect((await activity()).viewers).toEqual([{ id: member.id, name: member.name, image: member.image, viewedAt: expect.any(String) }])
    expect((await listNoteActivityForUser(member.id, workspace.id, note.id)).viewers).toEqual([])
    await setViewPreference(member.id, false)
    expect(await readViewPreference(member.id)).toEqual({ enabled: false })
    await visit()
    expect(await db.select().from(visits).where(eq(visits.userId, member.id))).toHaveLength(1)
    expect((await activity()).viewers).toEqual([])
    await setViewPreference(member.id, true)
    expect((await activity()).viewers).toEqual([])
    await visit()
    expect((await activity()).viewers).toHaveLength(1)
  })

  it('excludes guests and removes member views on departure', async () => {
    const { owner, member, workspace, note } = await setupNote()
    await insertShare({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id,
      granteeType: 'user', granteeId: member.id, accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await recordVisitForUser(member.id, workspace.id, 'note', note.id)
    await db.delete(members).where(eq(members.userId, member.id))
    await recordVisitForUser(member.id, workspace.id, 'note', note.id)
    expect(await recentMemberViews(workspace.id, note.id, 'other')).toEqual([])
    await recordVisitForUser(owner.id, workspace.id, 'note', note.id)
    expect((await listNoteActivityForUser(member.id, workspace.id, note.id)).viewers).toEqual([])
  })

  it('hides suspended members and skips new views while a note is trashed', async () => {
    const { owner, member, workspace, note } = await setupNote()
    const now = new Date().toISOString()
    const recent = () => recentMemberViews(workspace.id, note.id, owner.id)
    await db.update(notes).set({ deletedAt: now }).where(eq(notes.id, note.id))
    await recordMemberView(member.id, workspace.id, note.id, now)
    expect(await recent()).toEqual([])
    await db.update(notes).set({ deletedAt: null }).where(eq(notes.id, note.id))
    await recordMemberView(member.id, workspace.id, note.id, now)
    expect(await recent()).toHaveLength(1)
    await db.update(user).set({ suspendedAt: new Date(now) }).where(eq(user.id, member.id))
    expect(await recent()).toEqual([])
  })

  it('limits results to the 20 most recent distinct members and exposes only display fields', async () => {
    const { workspace, owner, note } = await setupNote()
    const last = Date.now()
    const ids: string[] = []
    for (let index = 0; index < 21; index++) {
      const viewer = await insertUser()
      ids.push(viewer.id)
      await insertMember(workspace.id, viewer.id)
      await recordMemberView(viewer.id, workspace.id, note.id, new Date(last - index * 1000).toISOString())
    }
    const activity = await listNoteActivityForUser(owner.id, workspace.id, note.id)
    expect(activity.viewers.map(viewer => viewer.id)).toEqual(ids.slice(0, 20))
    expect(Object.keys(activity.viewers[0]).sort()).toEqual(['id', 'image', 'name', 'viewedAt'])
    expect((await listNoteActivityForUser(owner.id, workspace.id, note.id, false)).viewers).toEqual([])
  })

  it('coalesces rapid visits and expires stale rows', async () => {
    const { owner, member, workspace, note } = await setupNote()
    const now = Date.now()
    const visit = (id: string, age: number) =>
      recordMemberView(id, workspace.id, note.id, new Date(now - age).toISOString())
    await visit(member.id, 91 * 86_400_000)
    await visit(owner.id, 360_000)
    await visit(owner.id, 60_000)
    await visit(owner.id, 0)
    expect(await recentMemberViews(workspace.id, note.id, 'other')).toEqual([
      { id: owner.id, name: owner.name, image: null, viewedAt: new Date(now - 60_000).toISOString() },
    ])
    await cleanupNoteViews()
    expect(await db.select().from(noteViews).where(eq(noteViews.noteId, note.id))).toHaveLength(1)
  })
})
