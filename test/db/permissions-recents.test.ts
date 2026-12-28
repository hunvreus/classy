import { expect, it } from 'vitest'
import { eq } from 'drizzle-orm'

import { db } from '@/db'
import { shares, visits, workspaces } from '@/db/app-schema'
import { deleteNoteForUser } from '@/server/workspace/note'
import { listWorkspaceVisits, recordVisitForUser } from '@/server/workspace/visit'
import { getDefaultWorkspaceRouteForUser, getWorkspaceLandingRouteForUser } from '@/server/workspace/view'
import { describeDb, setupDbTests } from './permissions-helpers'
import { id, insertMember, insertNote, insertShare, insertUser, insertVisit, insertWorkspace } from './helpers'

describeDb('recent resource permission database integration', () => {
  setupDbTests()

  it('keeps only the latest ten visits per user and workspace', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('visit-prune') })
    await insertMember(workspace.id, owner.id, 'owner')
    const noteRows = await Promise.all(
      Array.from({ length: 12 }, (_, index) => insertNote(workspace.id, { name: `Note ${index}` })),
    )

    for (const note of noteRows) {
      await recordVisitForUser(owner.id, workspace.id, 'note', note.id)
    }

    const storedVisits = await listWorkspaceVisits(owner.id, workspace.id, 20)
    expect(storedVisits).toHaveLength(10)
    expect(storedVisits.map((visit) => visit.resourceId)).not.toContain(noteRows[0].id)
    expect(storedVisits.map((visit) => visit.resourceId)).not.toContain(noteRows[1].id)
  }, 20_000)

  it('uses the latest workspace recent directly for workspace landing', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('workspace-landing') })
    await insertMember(workspace.id, owner.id, 'owner')
    const olderNote = await insertNote(workspace.id, { name: 'Older' })
    const deletedNote = await insertNote(workspace.id, {
      name: 'Deleted latest',
      deletedAt: '2026-01-03T00:00:00.000Z',
      deletedBy: owner.id,
    })
    await insertVisit({
      userId: owner.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: olderNote.id,
      visitedAt: '2026-01-02T00:00:00.000Z',
    })
    await insertVisit({
      userId: owner.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: deletedNote.id,
      visitedAt: '2026-01-03T00:00:00.000Z',
    })

    await expect(getWorkspaceLandingRouteForUser(owner.id, workspace.handle)).resolves.toMatchObject({
      href: `/${workspace.handle}/notes/${deletedNote.id}`,
    })

    const remainingVisits = await db.query.visits.findMany({ where: eq(visits.userId, owner.id) })
    expect(remainingVisits.map((visit) => visit.resourceId).sort()).toEqual([deletedNote.id, olderNote.id].sort())
  })

  it('uses inaccessible recents directly without deleting the visit row', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('revoked-recent') })
    await insertMember(workspace.id, owner.id, 'owner')
    const accessibleNote = await insertNote(workspace.id, { name: 'Accessible' })
    const revokedNote = await insertNote(workspace.id, { name: 'Revoked' })
    const share = await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: revokedNote.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: accessibleNote.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertVisit({
      userId: shared.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: accessibleNote.id,
      visitedAt: '2026-01-02T00:00:00.000Z',
    })
    await insertVisit({
      userId: shared.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: revokedNote.id,
      visitedAt: '2026-01-03T00:00:00.000Z',
    })

    await db.delete(shares).where(eq(shares.id, share.id))

    await expect(getWorkspaceLandingRouteForUser(shared.id, workspace.handle)).resolves.toMatchObject({
      href: `/${workspace.handle}/notes/${revokedNote.id}`,
    })
    await expect(getDefaultWorkspaceRouteForUser(shared.id)).resolves.toEqual({
      href: `/${workspace.handle}/notes/${revokedNote.id}`,
    })

    const remainingVisits = await db.query.visits.findMany({
      where: eq(visits.userId, shared.id),
      orderBy: (table, { asc }) => [asc(table.visitedAt)],
    })
    expect(remainingVisits.map((visit) => visit.resourceId)).toEqual([accessibleNote.id, revokedNote.id])
  })

  it('uses missing recents directly without deleting the visit row', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('missing-recent') })
    await insertMember(workspace.id, owner.id, 'owner')
    const accessibleNote = await insertNote(workspace.id, { name: 'Accessible' })
    await insertVisit({
      userId: owner.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: accessibleNote.id,
      visitedAt: '2026-01-02T00:00:00.000Z',
    })
    const missingNoteId = id('missing-note')
    await insertVisit({
      userId: owner.id,
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: missingNoteId,
      visitedAt: '2026-01-03T00:00:00.000Z',
    })

    await expect(getWorkspaceLandingRouteForUser(owner.id, workspace.handle)).resolves.toMatchObject({
      href: `/${workspace.handle}/notes/${missingNoteId}`,
    })

    const remainingVisits = await db.query.visits.findMany({ where: eq(visits.userId, owner.id) })
    expect(remainingVisits.map((visit) => visit.resourceId).sort()).toEqual([accessibleNote.id, missingNoteId].sort())
  })

  it('uses the latest user recent directly for root landing across workspaces', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const firstWorkspace = await insertWorkspace(owner.id, { handle: id('root-first') })
    const secondWorkspace = await insertWorkspace(owner.id, { handle: id('root-second') })
    await insertMember(firstWorkspace.id, owner.id, 'owner')
    await insertMember(secondWorkspace.id, owner.id, 'owner')
    const firstNote = await insertNote(firstWorkspace.id, { name: 'First' })
    const secondNote = await insertNote(secondWorkspace.id, { name: 'Second' })
    await insertVisit({
      userId: owner.id,
      workspaceId: firstWorkspace.id,
      resourceType: 'note',
      resourceId: firstNote.id,
      visitedAt: '2026-01-02T00:00:00.000Z',
    })
    await insertVisit({
      userId: owner.id,
      workspaceId: secondWorkspace.id,
      resourceType: 'note',
      resourceId: secondNote.id,
      visitedAt: '2026-01-03T00:00:00.000Z',
    })

    await expect(getDefaultWorkspaceRouteForUser(owner.id)).resolves.toEqual({
      href: `/${secondWorkspace.handle}/notes/${secondNote.id}`,
      target: { id: secondWorkspace.id, handle: secondWorkspace.handle },
    })
  })

  it('uses the default workspace root when there is no recent visit', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('default-root'), default: true })
    await insertMember(workspace.id, owner.id, 'owner')

    await expect(getDefaultWorkspaceRouteForUser(owner.id)).resolves.toEqual({
      href: `/${workspace.handle}`,
      target: { id: workspace.id, handle: workspace.handle },
    })
  })

  it('falls back to an active workspace when the most recent workspace is suspended', async () => {
    const owner = await insertUser()
    const home = await insertWorkspace(owner.id, { default: true })
    const other = await insertWorkspace(owner.id)
    await insertMember(home.id, owner.id, 'owner')
    await insertMember(other.id, owner.id, 'owner')
    const note = await insertNote(other.id)
    await insertVisit({
      userId: owner.id, workspaceId: other.id, resourceType: 'note',
      resourceId: note.id, visitedAt: '2026-01-02T00:00:00.000Z',
    })
    await db.update(workspaces).set({ suspendedAt: new Date().toISOString() }).where(eq(workspaces.id, other.id))
    await expect(getDefaultWorkspaceRouteForUser(owner.id)).resolves.toEqual({
      href: `/${home.handle}`, target: { id: home.id, handle: home.handle },
    })
  })

  it('never reuses a past visit as proof of workspace membership', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const visitor = await insertUser({ email: `${id('former')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('past') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertVisit({
      userId: visitor.id, workspaceId: workspace.id, resourceType: 'note',
      resourceId: note.id, visitedAt: '2026-01-02T00:00:00.000Z',
    })
    await expect(getDefaultWorkspaceRouteForUser(visitor.id)).resolves.toEqual({
      href: `/${workspace.handle}/notes/${note.id}`,
    })
    await expect(getWorkspaceLandingRouteForUser(visitor.id, workspace.handle)).rejects.toMatchObject({ status: 404 })
  })

  it('removes note visits when the note is moved to trash', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('visit-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await recordVisitForUser(owner.id, workspace.id, 'note', note.id)

    await deleteNoteForUser(owner.id, note.id, workspace.id)

    await expect(db.query.visits.findMany({ where: eq(visits.userId, owner.id) })).resolves.toEqual([])
  })
})
