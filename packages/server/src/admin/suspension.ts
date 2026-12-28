import { and, eq, isNull, like } from 'drizzle-orm'

import { db } from '@/db'
import { auditEvents, workspaces } from '@/db/app-schema'
import { apiTokens, session, user } from '@/db/auth-schema'
import { ApiError } from '@/server/api-error'
import { invalidateCollabUserAccess, invalidateCollabWorkspaceAccess } from '@/server/collab/invalidation'
import { publishWorkspaceAccessInvalidation } from '@/server/events/access'
import { publishUserEvent } from '@/server/user/events'
import { invalidateWorkspaceEntries } from '@/server/workspace/events'
import { personalWorkspace } from '@/server/workspace/personal'
import { assertSuperadmin, isSuperadminEmail, type AdminActor } from './service'

type RequestContext = Pick<typeof auditEvents.$inferInsert, 'ipAddress' | 'userAgent' | 'requestId'>
type Suspension = { suspended: boolean; reason?: string | null }

function change(actor: AdminActor, input: Suspension, kind: 'workspace' | 'user', id: string, context?: RequestContext) {
  const now = new Date()
  const reason = input.reason?.trim().slice(0, 500) || null
  const fields = {
    suspendedByUserId: input.suspended ? actor.id : null,
    suspensionReason: input.suspended ? reason : null,
  }
  return {
    account: { ...fields, suspendedAt: input.suspended ? now : null },
    workspace: { ...fields, suspendedAt: input.suspended ? now.toISOString() : null, updatedAt: now.toISOString() },
    audit: {
      ...context,
      id: crypto.randomUUID(),
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: `${kind}.${input.suspended ? 'suspended' : 'unsuspended'}`,
      scopeType: kind,
      scopeId: id,
      targetType: kind,
      targetId: id,
      reason,
      createdAt: now,
    },
  }
}

async function closeWorkspace(workspaceId: string) {
  publishWorkspaceAccessInvalidation({ workspaceId })
  await invalidateCollabWorkspaceAccess({ workspaceId })
}

export async function setUserSuspended(
  actor: AdminActor,
  targetUserId: string,
  input: Suspension & { suspendDefaultWorkspace?: boolean },
  context?: RequestContext,
) {
  assertSuperadmin(actor)
  if (targetUserId === actor.id && input.suspended) throw new ApiError(400, 'Cannot suspend your own account')

  const next = change(actor, input, 'user', targetUserId, context)
  const workspaceId = await db.transaction(async tx => {
    const target = await tx.query.user.findFirst({
      where: eq(user.id, targetUserId),
      columns: { email: true, suspendedAt: true },
    })
    if (!target) throw new ApiError(404, 'User not found')
    if (input.suspended && isSuperadminEmail(target.email)) throw new ApiError(400, 'Cannot suspend a superadmin account')

    const personal = await personalWorkspace(targetUserId, tx)
    const suspend = input.suspended && input.suspendDefaultWorkspace && personal
    await tx.update(user).set(next.account).where(eq(user.id, targetUserId))
    if (input.suspended) await tx.delete(session).where(eq(session.userId, targetUserId))
    if (suspend && !personal.suspendedAt) {
      await tx.update(workspaces).set(next.workspace).where(eq(workspaces.id, personal.id))
    }
    await tx.insert(auditEvents).values({
      ...next.audit,
      targetDisplay: target.email,
      metadata: {
        defaultWorkspaceId: personal?.id ?? null,
        defaultWorkspaceSuspended: Boolean(suspend),
        previousSuspendedAt: target.suspendedAt?.toISOString() ?? null,
      },
    })
    return suspend ? personal.id : null
  })

  if (input.suspended) {
    publishUserEvent({ type: 'session.revoked', userId: targetUserId })
    await invalidateCollabUserAccess(targetUserId)
    if (workspaceId) await closeWorkspace(workspaceId)
    const grants = await db.select({ scope: apiTokens.scopes }).from(apiTokens).where(and(
      eq(apiTokens.userId, targetUserId), isNull(apiTokens.revokedAt), like(apiTokens.scopes, 'tree:%'),
    ))
    for (const id of new Set(grants.map(row => row.scope.split(':')[1]))) {
      if (id && id !== workspaceId) invalidateWorkspaceEntries(id)
    }
  }
}

export async function setWorkspaceSuspended(
  actor: AdminActor,
  workspaceId: string,
  input: Suspension,
  context?: RequestContext,
) {
  assertSuperadmin(actor)
  const next = change(actor, input, 'workspace', workspaceId, context)
  await db.transaction(async tx => {
    const [workspace] = await tx.select({
      ownerEmail: user.email,
      personal: workspaces.default,
      suspendedAt: workspaces.suspendedAt,
    }).from(workspaces).leftJoin(user, eq(workspaces.createdByUserId, user.id))
      .where(eq(workspaces.id, workspaceId))
    if (!workspace) throw new ApiError(404, 'Workspace not found')
    if (input.suspended && workspace.personal && isSuperadminEmail(workspace.ownerEmail)) {
      throw new ApiError(400, 'Cannot suspend a superadmin default workspace')
    }
    await tx.update(workspaces).set(next.workspace).where(eq(workspaces.id, workspaceId))
    await tx.insert(auditEvents).values({ ...next.audit, metadata: { previousSuspendedAt: workspace.suspendedAt } })
  })
  if (input.suspended) await closeWorkspace(workspaceId)
}
