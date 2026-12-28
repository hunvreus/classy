import type { Transaction } from '@/db/operations'
import { deployment } from '@/server/deployment'
import { deliveryJob } from '@/server/notifications/queue'
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { folders, invites, jobs, members, notes, shares, workspaces } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { ApiError } from '@/server/api-error'
import { invalidateCollabResourceAccess, invalidateCollabWorkspaceAccess } from '@/server/collab/invalidation'
import { publishResourceAccessInvalidation, publishWorkspaceAccessInvalidation } from '@/server/events/access'
import { normalizeAccessLevel, requireShareAccess, requireWorkspaceRole, type AccessLevel } from '@/server/workspace/permissions'

export type InviteResourceType = 'workspace' | 'note' | 'folder'
export type WorkspaceInviteRole = 'admin' | 'member'
export type ResourceInviteAccessLevel = AccessLevel
type InviteAccessLevel = WorkspaceInviteRole | ResourceInviteAccessLevel
type Target = { workspaceId: string; resourceType: InviteResourceType; resourceId: string }
type Grant = {
  previousAccessLevel?: string
  notify?: () => Promise<void>
}

export function normalizeInviteResourceType(value: string): InviteResourceType {
  if (value === 'workspace' || value === 'note' || value === 'folder') {
    return value
  }

  throw new ApiError(400, 'Invalid invite resource type')
}

export function normalizeEmail(value: string) {
  const normalized = value.trim().toLocaleLowerCase()
  if (!normalized || !normalized.includes('@')) {
    throw new ApiError(400, 'Valid email is required')
  }

  return normalized
}

function normalizeWorkspaceInviteRole(value: string): WorkspaceInviteRole {
  if (value === 'admin' || value === 'member') {
    return value
  }

  throw new ApiError(400, 'Invalid workspace invite role')
}

export function normalizeStoredInviteAccessLevel(resourceType: InviteResourceType, accessLevel: string): InviteAccessLevel {
  return resourceType === 'workspace'
    ? normalizeWorkspaceInviteRole(accessLevel)
    : normalizeAccessLevel(accessLevel)
}

/**
 * Lists non-expired pending email invites for one resource.
 */
export async function listPendingInvites(workspaceId: string, resourceType: InviteResourceType, resourceId: string) {
  const now = new Date().toISOString()

  return db.query.invites.findMany({
    where: and(
      eq(invites.workspaceId, workspaceId),
      eq(invites.resourceType, resourceType),
      eq(invites.resourceId, resourceId),
      or(isNull(invites.expiresAt), gt(invites.expiresAt, now)),
    ),
    orderBy: (table, { desc }) => [desc(table.createdAt)],
  })
}

async function requireManager(tx: Transaction, userId: string, target: Target) {
  const { workspaceId, resourceId, resourceType } = target
  if (resourceType === 'workspace') {
    const { workspace } = await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin'], tx)
    return workspace.name
  }
  const { resourceName } = await requireShareAccess(userId, workspaceId, resourceType, resourceId, tx)
  return resourceName
}

function inviteTarget({ workspaceId, resourceId, resourceType }: Target) {
  return and(eq(invites.workspaceId, workspaceId), eq(invites.resourceType, resourceType), eq(invites.resourceId, resourceId))
}

// Editing a pending invitation must not re-grant access by email if the
// original invite was claimed, expired or revoked in another session.
export async function changePendingInvite(
  userId: string,
  target: Target,
  inviteId: string,
  accessLevel: InviteAccessLevel | null,
) {
  return db.transaction(async tx => {
    const resourceName = await requireManager(tx, userId, target)
    const where = and(inviteTarget(target), eq(invites.id, inviteId))
    const invite = await tx.query.invites.findFirst({ where })
    if (!invite || (accessLevel !== null && isInviteExpired(invite.expiresAt))) {
      throw new ApiError(404, 'Invite not found')
    }
    if (accessLevel === null) await tx.delete(invites).where(where)
    else if (accessLevel !== invite.accessLevel) {
      const level = normalizeStoredInviteAccessLevel(target.resourceType, accessLevel)
      await tx.update(invites).set({ accessLevel: level, updatedAt: new Date().toISOString() }).where(where)
    }
    return { resourceName, email: invite.email, previousAccessLevel: invite.accessLevel }
  })
}

type Invitation = Target & {
  email: string
  accessLevel: InviteAccessLevel
  invitedByUserId: string
  expiresAt?: string | null
}

async function savePendingInvite(tx: Transaction, input: Invitation) {
  const { workspaceId, resourceType, resourceId, email } = input
  const where = and(inviteTarget(input), eq(invites.email, email))
  const existing = await tx.query.invites.findFirst({ where })
  const pending = existing && !isInviteExpired(existing.expiresAt) ? existing : null
  const inviteId = pending?.id ?? crypto.randomUUID()
  const values = {
    accessLevel: input.accessLevel,
    invitedByUserId: input.invitedByUserId,
    expiresAt: input.expiresAt ?? null,
    updatedAt: new Date().toISOString(),
  }
  if (pending) {
    await tx.update(invites).set(values).where(where)
  } else {
    await deployment.checkCapacity?.(tx, workspaceId, { type: resourceType === 'workspace' ? 'member' : 'guest' })
    // Reissuing must not re-enable the old email link.
    if (existing) await tx.delete(invites).where(eq(invites.id, existing.id))
    await tx.insert(invites).values({
      id: inviteId, email, workspaceId, resourceId, resourceType, ...values, createdAt: values.updatedAt,
    })
  }
  await tx.insert(jobs).values(deliveryJob({ kind: 'pending', inviteId }))
  return { inviteId, previousAccessLevel: pending?.accessLevel }
}

async function grantAccessByEmail(input: Invitation) {
  const email = normalizeEmail(input.email)
  const { result, notify } = await db.transaction(async tx => {
    const resourceName = await requireManager(tx, input.invitedByUserId, input)
    const [recipient, duplicate] = await tx.query.user.findMany({
      where: sql`${user.email} = ${email} collate nocase`,
      columns: { id: true, emailVerified: true, suspendedAt: true },
      limit: 2,
    })
    if (duplicate) throw new ApiError(409, 'Multiple accounts match this email')
    if (recipient?.suspendedAt) throw new ApiError(409, 'Unable to invite this address.')
    if (!recipient?.emailVerified) {
      const pending = await savePendingInvite(tx, { ...input, email })
      return { result: { email, resourceName, ...pending, granteeId: null }, notify: undefined }
    }

    const { previousAccessLevel, notify } = await persistGrant({ ...input, userId: recipient.id }, tx)
    await tx.delete(invites).where(and(inviteTarget(input), eq(invites.email, email)))
    return { result: { email, resourceName, previousAccessLevel, inviteId: null, granteeId: recipient.id }, notify }
  })
  await notify?.()
  return result
}

export function grantWorkspaceAccessByEmail(input: {
  workspaceId: string
  email: string
  role: WorkspaceInviteRole
  invitedByUserId: string
  expiresAt?: string | null
}) {
  return grantAccessByEmail({
    workspaceId: input.workspaceId,
    resourceType: 'workspace',
    resourceId: input.workspaceId,
    email: input.email,
    accessLevel: input.role,
    invitedByUserId: input.invitedByUserId,
    expiresAt: input.expiresAt,
  })
}

export function grantResourceAccessByEmail(input: {
  workspaceId: string
  resourceType: Exclude<InviteResourceType, 'workspace'>
  resourceId: string
  email: string
  accessLevel: ResourceInviteAccessLevel
  invitedByUserId: string
  expiresAt?: string | null
}) {
  return grantAccessByEmail(input)
}

/**
 * Materializes all valid pending invites for the user's email after auth, then deletes them.
 */
export async function materializePendingInvitesForUser(userId: string) {
  const targetUser = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { email: true, emailVerified: true },
  })

  if (!targetUser?.email || !targetUser.emailVerified) {
    return { ok: true as const, count: 0 }
  }

  const email = normalizeEmail(targetUser.email)
  const rows = await db.query.invites.findMany({
    where: eq(invites.email, email),
  })

  let count = 0
  for (const invite of rows) {
    try {
      if (await consumeInvite(invite, userId)) count++
    } catch (error) {
      // Each invitation is independent of sign-in. A failed grant remains
      // pending and the explicit acceptance endpoint reports the reason.
      if (!(error instanceof ApiError && error.status === 409)) {
        console.warn('[invites] automatic acceptance failed', { inviteId: invite.id, error })
      }
    }
  }
  return { ok: true as const, count }
}

// A verified sign-in can consume the invitation before the browser returns.
// Remember the link on the grant itself, so revoking access also retires it.
export async function claimedInviteDestination(inviteId: string, userId: string) {
  const member = await db.query.members.findFirst({
    where: and(eq(members.inviteId, inviteId), eq(members.userId, userId)),
    columns: { workspaceId: true },
  })
  if (member) return getInviteDestinationPath({
    workspaceId: member.workspaceId, resourceType: 'workspace', resourceId: member.workspaceId,
  })
  const share = await db.query.shares.findFirst({
    where: and(eq(shares.inviteId, inviteId), eq(shares.granteeType, 'user'), eq(shares.granteeId, userId)),
    columns: { workspaceId: true, resourceType: true, resourceId: true },
  })
  return share ? getInviteDestinationPath(share) : null
}

export type InviteLandingView = {
  id: string
  email: string
  resourceType: InviteResourceType
  destinationPath: string
}

/**
 * Loads the public landing context for a valid pending invite.
 * Returns null for missing, expired, revoked, or deleted targets.
 */
export async function getInviteLandingView(inviteId: string): Promise<InviteLandingView | null> {
  const invite = await db.query.invites.findFirst({
    where: eq(invites.id, inviteId),
  })

  if (!invite || isInviteExpired(invite.expiresAt)) {
    return null
  }

  const destinationPath = await getInviteDestinationPath(invite)
  if (!destinationPath) {
    return null
  }

  return {
    id: invite.id,
    email: invite.email,
    resourceType: normalizeInviteResourceType(invite.resourceType),
    destinationPath,
  }
}

/**
 * Materializes one pending invite for an already authenticated matching user.
 */
export async function claimPendingInviteForUser(inviteId: string, userId: string) {
  const targetUser = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { email: true, emailVerified: true },
  })

  if (!targetUser?.email || !targetUser.emailVerified) {
    throw new ApiError(401, 'Unauthorized')
  }

  const invite = await db.query.invites.findFirst({
    where: eq(invites.id, inviteId),
  })

  if (!invite || isInviteExpired(invite.expiresAt)) {
    throw new ApiError(404, 'Invite unavailable')
  }

  if (normalizeEmail(targetUser.email) !== normalizeEmail(invite.email)) {
    throw new ApiError(403, 'Wrong account')
  }

  const destinationPath = await consumeInvite(invite, userId)
  if (!destinationPath) throw new ApiError(404, 'Invite unavailable')
  return { destinationPath }
}

async function consumeInvite(invite: typeof invites.$inferSelect, userId: string) {
  const granted = await db.transaction(async tx => {
    const row = await tx.query.invites.findFirst({
      where: and(eq(invites.id, invite.id), eq(invites.workspaceId, invite.workspaceId), eq(invites.email, invite.email)),
    })
    if (!row) return null
    if (isInviteExpired(row.expiresAt)) {
      await tx.delete(invites).where(eq(invites.id, row.id))
      return null
    }
    const recipient = await tx.query.user.findFirst({
      where: and(eq(user.id, userId), eq(user.emailVerified, true), isNull(user.suspendedAt)),
      columns: { email: true },
    })
    if (!recipient || normalizeEmail(recipient.email) !== row.email) return null
    const destinationPath = await getInviteDestinationPath(row, tx)
    if (!destinationPath) return null
    const resourceType = normalizeInviteResourceType(row.resourceType)
    const { notify } = await persistGrant({
      workspaceId: row.workspaceId,
      resourceId: row.resourceId,
      resourceType,
      userId,
      accessLevel: normalizeStoredInviteAccessLevel(resourceType, row.accessLevel),
      invitedByUserId: row.invitedByUserId,
      invitation: row,
    }, tx)
    await tx.delete(invites).where(eq(invites.id, row.id))
    return { destinationPath, notify }
  })
  await granted?.notify?.()
  return granted?.destinationPath
}

type GrantInput = {
  workspaceId: string
  resourceType: InviteResourceType
  resourceId: string
  userId: string
  accessLevel: InviteAccessLevel
  invitedByUserId: string
  invitation?: Pick<typeof invites.$inferSelect, 'id' | 'updatedAt'>
}

async function persistGrant(input: GrantInput, tx: Transaction): Promise<Grant> {
  const inviteId = input.invitation?.id
  const now = new Date().toISOString()

  const membership = and(eq(members.workspaceId, input.workspaceId), eq(members.userId, input.userId))
  const isMember = () => tx.query.members.findFirst({ where: membership, columns: { userId: true } })
  const duplicate = () => new ApiError(409, 'User is already a member of this workspace', undefined, 'already_workspace_member')

  if (input.resourceType === 'workspace') {
    const role = normalizeWorkspaceInviteRole(input.accessLevel)
    if (await isMember()) {
      if (!inviteId) throw duplicate()
      await tx.update(members).set({ inviteId }).where(membership)
      return {}
    }

    await deployment.checkCapacity?.(tx, input.workspaceId, { type: 'member', accepting: !!inviteId })
    await tx
      .insert(members)
      .values({
        workspaceId: input.workspaceId,
        userId: input.userId,
        role,
        inviteId,
        createdAt: now,
        updatedAt: now,
      })

    await tx.insert(jobs).values(deliveryJob({
      kind: 'member', workspaceId: input.workspaceId, userId: input.userId,
      invitedByUserId: input.invitedByUserId, createdAt: now, email: !inviteId,
    }))

    const scope = { workspaceId: input.workspaceId, userIds: [input.userId] }
    return {
      async notify() {
        await invalidateCollabWorkspaceAccess(scope)
        publishWorkspaceAccessInvalidation(scope)
      },
    }
  }

  if (input.userId === input.invitedByUserId) {
    throw new ApiError(400, 'You already have access')
  }

  const accessLevel = normalizeAccessLevel(input.accessLevel)
  const existing = await tx.query.shares.findFirst({
    where: and(
      eq(shares.workspaceId, input.workspaceId), eq(shares.resourceType, input.resourceType),
      eq(shares.resourceId, input.resourceId), eq(shares.granteeType, 'user'), eq(shares.granteeId, input.userId),
    ),
    columns: { id: true, accessLevel: true, updatedAt: true },
  })
  // A stale invitation still opens the grant, but cannot change newer access.
  if (existing && input.invitation && existing.updatedAt >= input.invitation.updatedAt) {
    await tx.update(shares).set({ inviteId }).where(eq(shares.id, existing.id))
    return {}
  }
  if (!existing) {
    if (!inviteId && await isMember()) throw duplicate()
    await deployment.checkCapacity?.(tx, input.workspaceId, { type: 'guest', id: input.userId })
  }
  const shareId = crypto.randomUUID()
  await tx
    .insert(shares)
    .values({
      id: shareId,
      inviteId,
      workspaceId: input.workspaceId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      granteeType: 'user',
      granteeId: input.userId,
      accessLevel,
      createdByUserId: input.invitedByUserId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [shares.workspaceId, shares.resourceType, shares.resourceId, shares.granteeType, shares.granteeId],
      set: {
        accessLevel,
        inviteId,
        updatedAt: now,
      },
    })

  if (!existing) {
    await tx.insert(jobs).values(deliveryJob({ kind: 'share', shareId, email: !inviteId }))
  }

  const scope = {
    workspaceId: input.workspaceId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    userIds: [input.userId],
  }
  return {
    previousAccessLevel: existing?.accessLevel,
    async notify() {
      await invalidateCollabResourceAccess(scope)
      publishResourceAccessInvalidation(scope)
    },
  }
}

function isInviteExpired(expiresAt: string | null) {
  return Boolean(expiresAt && Date.parse(expiresAt) <= Date.now())
}

export async function getInviteDestinationPath(
  invite: Pick<typeof invites.$inferSelect, 'workspaceId' | 'resourceType' | 'resourceId'>,
  reader: Pick<typeof db, 'query'> = db,
) {
  const workspace = await reader.query.workspaces.findFirst({
    where: eq(workspaces.id, invite.workspaceId),
    columns: { handle: true, id: true, suspendedAt: true },
  })

  if (!workspace || workspace.suspendedAt) {
    return null
  }

  const resourceType = normalizeInviteResourceType(invite.resourceType)
  if (resourceType === 'workspace') {
    return `/${workspace.handle}`
  }

  if (resourceType === 'note') {
    const note = await reader.query.notes.findFirst({
      where: and(eq(notes.workspaceId, workspace.id), eq(notes.id, invite.resourceId), isNull(notes.deletedAt)),
      columns: { id: true },
    })

    return note ? `/${workspace.handle}/notes/${note.id}` : null
  }

  const folder = await reader.query.folders.findFirst({
    where: and(eq(folders.workspaceId, workspace.id), eq(folders.id, invite.resourceId), isNull(folders.deletedAt)),
    columns: { id: true },
  })

  return folder ? `/${workspace.handle}/folders/${folder.id}` : null
}
