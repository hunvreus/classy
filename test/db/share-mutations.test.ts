import { afterEach, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { events, invites, jobs, members, shares } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { claimPendingInviteForUser, claimedInviteDestination } from '@/server/invites/service'
import {
  deleteUserShareForUser, listSharesForUser, revokeShareInviteForUser,
  setPublicShareForUser, upsertUserShareForUser,
} from '@/server/shares/service'
import {
  inviteWorkspaceMemberForUser, removeWorkspaceMemberForUser, revokeWorkspaceInviteForUser,
  updateWorkspaceInviteRoleForUser, updateWorkspaceMemberRoleForUser,
} from '@/server/workspace/settings'
import { beforeWorkspaceWrite, describeDb, setupDbTests } from './permissions-helpers'
import { insertFolder, insertInvite, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'

async function fixture() {
  const owner = await insertUser()
  const admin = await insertUser()
  const recipient = await insertUser()
  const { id: workspace } = await insertWorkspace(owner.id)
  await insertMember(workspace, owner.id, 'owner')
  await insertMember(workspace, admin.id, 'admin')
  const note = await insertNote(workspace)
  return { owner, admin, recipient, workspace, note }
}

describeDb('sharing commits', () => {
  setupDbTests()
  afterEach(() => { vi.restoreAllMocks() })

  it.each(['user', 'pending', 'link', 'member', 'role'])('checks the acting member at the time of the %s change', async kind => {
    const { admin, recipient, workspace, note } = await fixture()
    if (kind === 'role') await insertMember(workspace, recipient.id, 'member')
    beforeWorkspaceWrite(() => db.delete(members).where(and(eq(members.workspaceId, workspace), eq(members.userId, admin.id))))
    const write = kind === 'role' ? updateWorkspaceMemberRoleForUser(admin.id, workspace, recipient.id, 'admin')
      : kind === 'member' ? inviteWorkspaceMemberForUser(admin.id, workspace, { email: recipient.email, role: 'member' })
      : kind === 'link' ? setPublicShareForUser(admin.id, workspace, 'note', note.id, 'edit')
      : upsertUserShareForUser(admin.id, workspace, 'note', note.id, {
        accessLevel: 'edit', email: kind === 'user' ? recipient.email : 'pending@example.com',
      })
    await expect(write).rejects.toMatchObject({ status: 404 })
    expect(await db.query.shares.findMany({ where: eq(shares.workspaceId, workspace) })).toHaveLength(0)
    expect(await db.query.invites.findMany({ where: eq(invites.workspaceId, workspace) })).toHaveLength(0)
    const recipientRow = await db.query.members.findFirst({ where: eq(members.userId, recipient.id) })
    expect(recipientRow?.role).toBe(kind === 'role' ? 'member' : undefined)
  })

  it.each([true, false])('preserves the origin and records delegated removals when revoke is %s', async revoke => {
    const { owner, workspace, note, admin, recipient } = await fixture()
    const scope = [admin.id, workspace, 'note', note.id] as const
    await setPublicShareForUser(...scope, 'view')
    await upsertUserShareForUser(...scope, { email: recipient.email, accessLevel: 'edit' })
    const pending = await upsertUserShareForUser(...scope, { email: 'pending@example.com', accessLevel: 'view' })
    await upsertUserShareForUser(owner.id, workspace, 'note', note.id, {
      granteeId: recipient.id, accessLevel: 'comment',
    })
    const folder = await insertFolder(workspace)
    await setPublicShareForUser(owner.id, workspace, 'folder', folder.id, 'view')

    await removeWorkspaceMemberForUser(owner.id, workspace, admin.id, revoke)
    const removed = await db.query.events.findMany({
      where: and(eq(events.workspaceId, workspace), eq(events.type, 'share.removed')),
    })
    expect(removed).toHaveLength(revoke ? 3 : 0)
    if (revoke) {
      expect(removed.every(row => row.actorUserId === owner.id && row.resourceId === note.id)).toBe(true)
      expect(removed.map(row => row.data)).toEqual(expect.arrayContaining([
        expect.objectContaining({ granteeType: 'public', accessLevel: 'view' }),
        expect.objectContaining({ granteeId: recipient.id, accessLevel: 'comment' }),
        expect.objectContaining({ inviteId: pending.invites[0].id, email: 'pending@example.com' }),
      ]))
    }
    expect(await db.query.shares.findMany({ where: eq(shares.resourceId, note.id) })).toHaveLength(revoke ? 0 : 2)
    expect(await db.query.invites.findMany({ where: eq(invites.resourceId, note.id) })).toHaveLength(revoke ? 0 : 1)
    expect(await db.query.shares.findFirst({ where: eq(shares.resourceId, folder.id) })).toBeDefined()
  })

  it('does not create a dormant share or send a second invitation to a member', async () => {
    const { owner, admin, workspace, note } = await fixture()
    const before = await db.select({ id: jobs.id }).from(jobs)
    await expect(upsertUserShareForUser(owner.id, workspace, 'note', note.id, {
      email: admin.email, accessLevel: 'edit',
    })).rejects.toMatchObject({ status: 409, code: 'already_workspace_member' })
    expect(await db.select().from(shares).where(eq(shares.resourceId, note.id))).toHaveLength(0)
    expect(await db.select({ id: jobs.id }).from(jobs)).toEqual(before)
  })

  it('can revoke a dormant guest share without removing membership', async () => {
    const { owner, recipient, workspace, note } = await fixture()
    const scope = [owner.id, workspace, 'note', note.id] as const
    await upsertUserShareForUser(...scope, { email: recipient.email, accessLevel: 'view' })
    await insertMember(workspace, recipient.id, 'member')
    expect((await listSharesForUser(...scope)).shares).toMatchObject([{ ignored: true }])
    await deleteUserShareForUser(...scope, recipient.id)
    expect((await listSharesForUser(...scope)).shares).toHaveLength(0)
    expect(await db.query.members.findFirst({ where: eq(members.userId, recipient.id) })).toBeDefined()
  })

  it.each(['workspace', 'note'])('declines direct %s grants to suspended accounts before queuing mail', async kind => {
    const { owner, recipient, workspace, note } = await fixture()
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, recipient.id))
    const before = await db.select({ id: jobs.id }).from(jobs)
    const grant = kind === 'workspace'
      ? inviteWorkspaceMemberForUser(owner.id, workspace, { email: recipient.email, role: 'member' })
      : upsertUserShareForUser(owner.id, workspace, 'note', note.id, { email: recipient.email, accessLevel: 'view' })
    await expect(grant).rejects.toMatchObject({ status: 409, message: 'Unable to invite this address.' })
    expect(await db.select().from(shares).where(eq(shares.resourceId, note.id))).toHaveLength(0)
    expect(await db.select({ id: jobs.id }).from(jobs)).toEqual(before)
    expect(await db.query.members.findFirst({ where: eq(members.userId, recipient.id) })).toBeUndefined()
  })

  it('creates a fresh invitation after expiry and keeps its predecessor unclaimable', async () => {
    const { owner, workspace, note } = await fixture()
    const email = 'again@example.com'
    const stale = await insertInvite({
      workspaceId: workspace, resourceType: 'note', resourceId: note.id, email,
      accessLevel: 'full_access', invitedByUserId: owner.id, expiresAt: '2000-01-01T00:00:00.000Z',
    })
    const current = await upsertUserShareForUser(owner.id, workspace, 'note', note.id, { email, accessLevel: 'view' })
    expect(current.invites[0].id).not.toBe(stale.id)
    expect(await db.query.events.findFirst({ where: and(eq(events.workspaceId, workspace), eq(events.type, 'share.created')) })).toBeDefined()
    const invited = await insertUser({ email })
    await expect(claimPendingInviteForUser(stale.id, invited.id)).rejects.toMatchObject({ status: 404 })
    await claimPendingInviteForUser(current.invites[0].id, invited.id)
    expect(await db.select().from(shares).where(eq(shares.resourceId, note.id))).toMatchObject([{ accessLevel: 'view' }])
  })

  it('recognizes an existing verified recipient with mixed-case email', async () => {
    const { owner, workspace, note } = await fixture()
    const recipient = await insertUser({ email: 'Case.Sensitive@Example.com' })
    const view = await upsertUserShareForUser(owner.id, workspace, 'note', note.id, {
      email: recipient.email.toLowerCase(), accessLevel: 'view',
    })
    expect(view).toMatchObject({ invites: [], shares: [{ granteeId: recipient.id }] })
  })

  it('does not pick an account arbitrarily when multiple emails match', async () => {
    const { owner, workspace, note } = await fixture()
    await insertUser({ email: 'Mixed@example.com' })
    await insertUser({ email: 'mixed@example.com' })
    await expect(upsertUserShareForUser(owner.id, workspace, 'note', note.id, {
      email: 'mixed@example.com', accessLevel: 'edit',
    })).rejects.toMatchObject({ status: 409 })
    expect(await db.query.shares.findFirst({ where: eq(shares.resourceId, note.id) })).toBeUndefined()
  })

  it.each(['view', 'full_access'])('does not let a stale %s invitation replace explicit access', async accessLevel => {
    const { owner, workspace, note, admin, recipient } = await fixture()
    const target = { workspaceId: workspace, resourceType: 'note', resourceId: note.id }
    const row = await insertInvite({ ...target, accessLevel, email: recipient.email, invitedByUserId: admin.id })
    const share = await insertShare({
      ...target, granteeType: 'user', granteeId: recipient.id, accessLevel: 'edit', createdByUserId: owner.id,
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
    const { destinationPath } = await claimPendingInviteForUser(row.id, recipient.id)
    expect(await claimedInviteDestination(row.id, recipient.id)).toBe(destinationPath)
    expect(await db.query.shares.findFirst({ where: eq(shares.id, share.id) }))
      .toMatchObject({ accessLevel: 'edit', createdByUserId: owner.id })
    expect(await db.query.invites.findFirst({ where: eq(invites.id, row.id) })).toBeUndefined()
  })

  it('rechecks the verified recipient at claim time and leaves their invitation intact on mismatch', async () => {
    const { owner, workspace, note, recipient } = await fixture()
    const row = await insertInvite({
      workspaceId: workspace, resourceType: 'note', resourceId: note.id,
      accessLevel: 'view', email: recipient.email, invitedByUserId: owner.id,
    })
    beforeWorkspaceWrite(() => db.update(user).set({ emailVerified: false }).where(eq(user.id, recipient.id)))
    await expect(claimPendingInviteForUser(row.id, recipient.id)).rejects.toMatchObject({ status: 404 })
    expect(await db.query.invites.findFirst({ where: eq(invites.id, row.id) })).toBeDefined()
    expect(await db.query.shares.findFirst({ where: eq(shares.resourceId, note.id) })).toBeUndefined()
  })

  it('changes public and direct access under an inherited folder grant and never recreates a deleted grant', async () => {
    const { workspace, owner, recipient } = await fixture()
    const guest = await insertUser()
    const folder = await insertFolder(workspace)
    const note = await insertNote(workspace, { parentFolderId: folder.id })
    await insertShare({
      workspaceId: workspace, resourceType: 'folder', resourceId: folder.id, granteeType: 'user',
      granteeId: guest.id, accessLevel: 'full_access', createdByUserId: owner.id,
    })
    const scope = [guest.id, workspace, 'note', note.id] as const
    await setPublicShareForUser(...scope, 'view')
    await setPublicShareForUser(...scope, 'comment')
    await upsertUserShareForUser(...scope, { email: recipient.email, accessLevel: 'view' })
    const updated = await upsertUserShareForUser(...scope, { granteeId: recipient.id, accessLevel: 'edit' })
    expect(updated).toMatchObject({ publicAccess: 'comment', shares: [{ granteeId: recipient.id, accessLevel: 'edit' }] })
    await setPublicShareForUser(...scope, 'off')
    await deleteUserShareForUser(...scope, recipient.id)
    await expect(upsertUserShareForUser(...scope, { granteeId: recipient.id, accessLevel: 'edit' }))
      .rejects.toMatchObject({ status: 404 })
    expect(await listSharesForUser(...scope)).toMatchObject({ publicAccess: 'off', shares: [] })
  })

  it('updates and revokes the intended pending invitation without crossing resource or workspace boundaries', async () => {
    const { workspace, note, admin } = await fixture()
    const email = 'guest@example.com'
    const scope = [admin.id, workspace, 'note', note.id] as const
    const view = await upsertUserShareForUser(...scope, { email, accessLevel: 'view' })
    const inviteId = view.invites[0].id
    await inviteWorkspaceMemberForUser(admin.id, workspace, { email, role: 'member' })
    const member = await db.query.invites.findFirst({
      where: and(eq(invites.workspaceId, workspace), eq(invites.resourceType, 'workspace')),
    })
    if (!member) throw new Error('Missing member invite')
    await expect(revokeShareInviteForUser(...scope, member.id)).rejects.toMatchObject({ status: 404 })
    await expect(revokeWorkspaceInviteForUser(admin.id, workspace, inviteId)).rejects.toMatchObject({ status: 404 })
    await updateWorkspaceInviteRoleForUser(admin.id, workspace, member.id, 'admin')
    await expect(upsertUserShareForUser(...scope, { inviteId, accessLevel: 'edit' })).resolves.toMatchObject({
      invites: [{ id: inviteId, accessLevel: 'edit' }],
    })
    await revokeShareInviteForUser(...scope, inviteId)
    await revokeWorkspaceInviteForUser(admin.id, workspace, member.id)
    await expect(upsertUserShareForUser(...scope, { inviteId, accessLevel: 'edit' })).rejects.toMatchObject({ status: 404 })
    expect(await db.query.invites.findMany({ where: eq(invites.workspaceId, workspace) })).toHaveLength(0)
  })

  it('does not update an expired invitation through a stale dialog', async () => {
    const { owner, workspace, note } = await fixture()
    const row = await insertInvite({
      workspaceId: workspace, resourceType: 'note', resourceId: note.id, accessLevel: 'view',
      email: 'stale@example.com', invitedByUserId: owner.id, expiresAt: '2000-01-01T00:00:00.000Z',
    })
    await expect(upsertUserShareForUser(owner.id, workspace, 'note', note.id, {
      inviteId: row.id, accessLevel: 'full_access',
    })).rejects.toMatchObject({ status: 404 })
    expect((await db.query.invites.findFirst({ where: eq(invites.id, row.id) }))?.accessLevel).toBe('view')
  })
})
