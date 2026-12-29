import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import * as collab from '@/server/collab/invalidation'
import { flushDocState } from '@/server/collab/state'
import { loadYjs } from '@/server/collab/snapshot'
import { userVersionActor } from '@/server/workspace/history'

import { makeSignature } from 'better-auth/crypto'
import { getAuth } from '@/lib/auth'
import { requireSession } from '@/server/api'
import { personalWorkspace } from '@/server/workspace/personal'
import { updateProfileForUser } from '@/server/profile/service'
import { db } from '@/db'
import { auditEvents, workspaces } from '@/db/app-schema'
import { session, user } from '@/db/auth-schema'
import {
  assertSuperadmin,
  assertUserActive,
  listAdminAuditEvents,
  listAdminUsers,
  listAdminWorkspaces,
} from '@/server/admin/service'
import { setUserSuspended, setWorkspaceSuspended } from '@/server/admin/suspension'
import { subscribeUserEvents } from '@/server/user/events'
import { getNoteForUser } from '@/server/workspace/note'
import { requireWorkspaceMembership } from '@/server/workspace/permissions'
import { getWorkspaceView } from '@/server/workspace/view'
import { id, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'

describeDb('admin service database integration', () => {
  setupDbTests()

  const previousSuperadminEmails = process.env.SUPERADMIN_EMAILS
  let adminEmail = ''

  beforeEach(() => {
    adminEmail = `${id('admin')}@example.com`
    process.env.SUPERADMIN_EMAILS = adminEmail
  })

  afterEach(() => {
    process.env.SUPERADMIN_EMAILS = previousSuperadminEmails
  })

  it('requires an env-configured superadmin email', async () => {
    const admin = await insertUser({ email: adminEmail })
    const other = await insertUser({ email: `${id('other')}@example.com` })

    expect(() => assertSuperadmin({ id: admin.id, emailVerified: false, email: admin.email })).toThrow()
    expect(() => assertSuperadmin({ id: admin.id, emailVerified: true, email: admin.email })).not.toThrow()
    expect(() => assertSuperadmin({ id: other.id, emailVerified: true, email: other.email })).toThrow()
  })

  it('suspends users, revokes sessions, and records audit events', async () => {
    const admin = await insertUser({ email: adminEmail })
    const target = await insertUser({ email: `${id('target')}@example.com` })
    await db.insert(session).values({
      id: id('session'),
      token: id('token'),
      userId: target.id,
      expiresAt: new Date('2999-01-01T00:00:00.000Z'),
      ipAddress: null,
      userAgent: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    })

    await setUserSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      target.id,
      { reason: 'abuse report', suspended: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    )

    const row = await db.query.user.findFirst({ where: eq(user.id, target.id) })
    const sessions = await db.query.session.findMany({ where: eq(session.userId, target.id) })
    const audit = await db.query.auditEvents.findFirst({
      where: eq(auditEvents.targetId, target.id),
    })

    expect(row?.suspendedAt).toBeInstanceOf(Date)
    expect(row?.suspensionReason).toBe('abuse report')
    expect(sessions).toEqual([])
    expect(audit).toMatchObject({
      action: 'user.suspended',
      actorKind: 'user',
      actorUserId: admin.id,
      reason: 'abuse report',
      targetType: 'user',
    })
  })

  it('reads suspension on the fresh session join and revokes a surviving session', async () => {
    const owner = await insertUser()
    const { internalAdapter, authCookies, secret } = await getAuth().$context
    const current = await internalAdapter.createSession(owner.id)
    const signed = current.token + '.' + await makeSignature(current.token, secret)
    const headers = new Headers({ cookie: authCookies.sessionToken.name + '=' + encodeURIComponent(signed) })
    expect((await requireSession(headers)).user.suspendedAt).toBeNull()
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, owner.id))
    await expect(requireSession(headers)).rejects.toMatchObject({ status: 403 })
    expect(await db.query.session.findFirst({ where: eq(session.userId, owner.id) })).toBeUndefined()
    await expect(requireSession(headers)).rejects.toMatchObject({ status: 401 })
  })

  it('does not create a new session or personal workspace for a suspended account', async () => {
    const target = await insertUser()
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, target.id))
    const { internalAdapter } = await getAuth().$context
    expect(await internalAdapter.createSession(target.id)).toBeNull()
    expect(await personalWorkspace(target.id)).toBeUndefined()
    expect(await db.query.session.findFirst({ where: eq(session.userId, target.id) })).toBeUndefined()
  })

  it('optionally suspends a user default workspace when suspending the user', async () => {
    const admin = await insertUser({ email: adminEmail })
    const target = await insertUser({ email: `${id('target-default')}@example.com` })
    const workspace = await insertWorkspace(target.id, { default: true })
    await insertMember(workspace.id, target.id, 'owner')
    await db.update(user).set({ defaultWorkspaceId: workspace.id }).where(eq(user.id, target.id))

    await setUserSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      target.id,
      { reason: 'abuse report', suspendDefaultWorkspace: true, suspended: true },
    )

    const workspaceRow = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspace.id) })
    const audit = await db.query.auditEvents.findFirst({
      where: eq(auditEvents.targetId, target.id),
    })

    expect(workspaceRow?.suspendedAt).toBeTruthy()
    expect(workspaceRow?.suspensionReason).toBe('abuse report')
    expect(audit?.metadata).toMatchObject({
      defaultWorkspaceId: workspace.id,
      defaultWorkspaceSuspended: true,
    })
    await setUserSuspended(admin, target.id, { suspended: false })
    await expect(updateProfileForUser(target.id, { handle: 'profile-change' }))
      .rejects.toMatchObject({ status: 403, message: 'Workspace suspended' })
    await setWorkspaceSuspended(admin, workspace.id, { suspended: false })
    await expect(updateProfileForUser(target.id, { handle: 'profile-change' }))
      .resolves.toMatchObject({ handle: 'profile-change' })
  })

  it('does not treat a stale default pointer as ownership of another workspace', async () => {
    const admin = await insertUser({ email: adminEmail })
    const owner = await insertUser()
    const other = await insertWorkspace(owner.id, { default: true })
    await insertMember(other.id, owner.id, 'owner')
    const target = await insertUser({ defaultWorkspaceId: other.id })
    await insertMember(other.id, target.id, 'member')
    await setUserSuspended(admin, target.id, { suspendDefaultWorkspace: true, suspended: true })
    const row = await db.query.workspaces.findFirst({ where: eq(workspaces.id, other.id) })
    expect(row?.suspendedAt).toBeNull()
    const audit = await db.query.auditEvents.findFirst({ where: eq(auditEvents.targetId, target.id) })
    expect(audit?.metadata).toMatchObject({ defaultWorkspaceSuspended: false })
  })

  it('invalidates active editors for both members and guests and rejects delayed writes', async () => {
    const admin = await insertUser({ email: adminEmail })
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const other = await insertWorkspace(owner.id)
    const target = await insertUser()
    await insertMember(workspace.id, target.id, 'member')
    const note = await insertNote(workspace.id, { content: 'before' })
    const shared = await insertNote(other.id)
    await insertShare({
      workspaceId: other.id, resourceType: 'note', resourceId: shared.id,
      granteeType: 'user', granteeId: target.id, accessLevel: 'edit', createdByUserId: owner.id,
    })
    const invalidated = vi.fn()
    const unsubscribe = subscribeUserEvents(target.id, invalidated)
    const closeEditors = vi.spyOn(collab, 'invalidateCollabUserAccess').mockResolvedValue()
    const invalidate = vi.spyOn(collab, 'invalidateCollabWorkspaceAccess').mockResolvedValue()
    const { Doc } = await loadYjs()
    const doc = new Doc()
    try {
      await setUserSuspended(admin, target.id, { suspended: true })
      doc.getText('content').insert(0, 'after')
      const flushed = await flushDocState(note.id, doc, [userVersionActor(target.id, new Date().toISOString())])
      expect(flushed.rejected).toBe(true)
      expect(closeEditors).toHaveBeenCalledWith(target.id)
      expect(invalidated).toHaveBeenCalledWith({ type: 'session.revoked', userId: target.id })
      const guestWrite = await flushDocState(shared.id, doc, [userVersionActor(target.id, new Date().toISOString())])
      expect(guestWrite.rejected).toBe(true)
      await setWorkspaceSuspended(admin, workspace.id, { suspended: true })
      expect(invalidate).toHaveBeenCalledWith({ workspaceId: workspace.id })
    } finally {
      unsubscribe()
      closeEditors.mockRestore()
      invalidate.mockRestore()
      doc.destroy()
    }
  })

  it('rejects a cached session when the account is gone', async () => {
    await expect(assertUserActive(id('missing'))).rejects.toMatchObject({ status: 401 })
  })

  it('rolls back suspensions when their audit records cannot be saved', async () => {
    const admin = await insertUser({ email: adminEmail })
    const target = await insertUser()
    const workspace = await insertWorkspace(target.id)
    await db.run(sql`create trigger reject_audit before insert on audit_events begin select raise(abort, 'audit unavailable'); end`)
    try {
      await expect(setUserSuspended(admin, target.id, { suspended: true })).rejects.toThrow()
      await expect(setWorkspaceSuspended(admin, workspace.id, { suspended: true })).rejects.toThrow()
      const account = await db.query.user.findFirst({ where: eq(user.id, target.id) })
      const row = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspace.id) })
      expect([account?.suspendedAt, row?.suspendedAt]).toEqual([null, null])
    } finally {
      await db.run(sql`drop trigger reject_audit`)
    }
  })

  it('does not allow suspending a superadmin account', async () => {
    const admin = await insertUser({ email: adminEmail })
    const otherAdminEmail = `${id('other-admin')}@example.com`
    const otherAdmin = await insertUser({ email: otherAdminEmail })
    process.env.SUPERADMIN_EMAILS = `${adminEmail},${otherAdminEmail}`

    await expect(setUserSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      otherAdmin.id,
      { reason: 'mistake', suspended: true },
    )).rejects.toSatisfy((error) => {
      expectApiError(error, 400)
      return true
    })
  })

  it('does not allow a superadmin to suspend themselves', async () => {
    const admin = await insertUser({ email: adminEmail })

    await expect(setUserSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      admin.id,
      { reason: 'mistake', suspended: true },
    )).rejects.toSatisfy((error) => {
      expectApiError(error, 400)
      return true
    })
  })

  it('blocks normal workspace access after workspace suspension', async () => {
    const admin = await insertUser({ email: adminEmail })
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')

    await expect(requireWorkspaceMembership(owner.id, workspace.id)).resolves.toMatchObject({
      role: 'owner',
    })

    await setWorkspaceSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      workspace.id,
      { reason: 'billing issue', suspended: true },
    )

    await expect(requireWorkspaceMembership(owner.id, workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 403)
      return true
    })

    await setWorkspaceSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      workspace.id,
      { suspended: false },
    )

    await expect(requireWorkspaceMembership(owner.id, workspace.id)).resolves.toMatchObject({
      role: 'owner',
    })
  })

  it('blocks shared and public resource access after workspace suspension', async () => {
    const admin = await insertUser({ email: adminEmail })
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const visitor = await insertUser({ email: `${id('visitor')}@example.com` })
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await expect(getWorkspaceView(shared.id, workspace.id)).resolves.toMatchObject({
      workspace: { id: workspace.id },
    })
    await expect(getNoteForUser(visitor.id, note.id, workspace.id)).resolves.toMatchObject({
      id: note.id,
    })

    await setWorkspaceSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      workspace.id,
      { reason: 'terms issue', suspended: true },
    )

    await expect(getWorkspaceView(shared.id, workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 403)
      return true
    })
    await expect(getNoteForUser(visitor.id, note.id, workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 403)
      return true
    })
  })

  it('does not allow suspending a superadmin default workspace', async () => {
    const admin = await insertUser({ email: adminEmail })
    const workspace = await insertWorkspace(admin.id, {
      default: true,
      handle: id('superadmin-default'),
    })
    await insertMember(workspace.id, admin.id, 'owner')

    const rows = await listAdminWorkspaces({ id: admin.id, emailVerified: true, email: admin.email }, { query: workspace.handle })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: workspace.id,
      isProtectedSuperadminDefault: true,
    })
    await expect(setWorkspaceSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      workspace.id,
      { reason: 'mistake', suspended: true },
    )).rejects.toSatisfy((error) => {
      expectApiError(error, 400)
      return true
    })
  })

  it('lists users with team counts for superadmins', async () => {
    const admin = await insertUser({ email: adminEmail })
    const target = await insertUser({ email: `${id('target-list')}@example.com` })
    const workspace = await insertWorkspace(target.id)
    await insertMember(workspace.id, target.id, 'owner')

    const rows = await listAdminUsers({ id: admin.id, emailVerified: true, email: admin.email }, { query: target.email })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      email: target.email,
      teamCount: 1,
    })
  })

  it('lists admin audit events for superadmins', async () => {
    const admin = await insertUser({ email: adminEmail })
    const target = await insertUser({ email: `${id('audit-target')}@example.com` })

    await setUserSuspended(
      { id: admin.id, emailVerified: true, email: admin.email },
      target.id,
      { reason: 'terms violation', suspended: true },
    )

    const rows = await listAdminAuditEvents({ id: admin.id, emailVerified: true, email: admin.email }, { query: target.email })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: 'user.suspended',
      actorEmail: admin.email,
      actorKind: 'user',
      reason: 'terms violation',
      targetId: target.id,
      targetType: 'user',
    })
  })
})
