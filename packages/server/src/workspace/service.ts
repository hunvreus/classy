import { personalWorkspace, personalWorkspaceQuery } from './personal'
import { deployment } from '@/server/deployment'
import { invalidateCollabWorkspaceAccess } from '@/server/collab/invalidation'
import { and, eq, exists, sql } from 'drizzle-orm'

import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { members, workspaces } from '@/db/app-schema'
import { sanitizeEntryName } from '@/lib/workspace/names'
import { actingUserRef as userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { isUniqueViolation } from '@/server/db-errors'
import { publishWorkspaceAccessInvalidation } from '@/server/events/access'
import { insertFirstNote } from '@/server/workspace/entry'
import {
  allocateUniqueHandle,
  defaultWorkspaceName,
  getHandleCandidate,
  handleTaken,
  normalizeHandle,
} from '@/server/workspace/handle'
import { requireWorkspaceMembership, type WorkspaceRole } from '@/server/workspace/permissions'

export async function getWorkspaceForUser(userId: string, workspaceId?: string | null) {
  if (workspaceId) {
    return (await requireWorkspaceMembership(userId, workspaceId)).workspace
  }

  const personal = await getOrCreateWorkspaceForUser(userId)
  if (!personal.suspendedAt) return personal
  const [available] = await listWorkspacesForUser(userId)
  if (!available) throw new ApiError(403, 'Workspace suspended')
  return available
}

export async function listWorkspacesForUser(userId: string) {
  await getOrCreateWorkspaceForUser(userId)

  const rows = await db
    .select({ role: members.role, workspace: workspaces })
    .from(workspaces)
    .innerJoin(members, and(eq(members.workspaceId, workspaces.id), eq(members.userId, userId)))
    .where(sql`${workspaces.suspendedAt} is null`)
    .orderBy(sql`${workspaces.default} desc`, sql`${workspaces.name} asc`)

  return rows.map((row) => ({
    ...row.workspace,
    accessKind: 'member' as const,
    role: row.role as WorkspaceRole,
  }))
}

export async function getOrCreateWorkspaceForUser(userId: string) {
  const [userRow, existing] = await Promise.all([
    db.query.user.findFirst({
      where: eq(user.id, userId),
      columns: { id: true, handle: true, name: true, suspendedAt: true, defaultWorkspaceId: true },
    }),
    personalWorkspace(userId),
  ])

  if (!userRow) {
    throw new ApiError(404, 'User not found')
  }

  if (userRow.suspendedAt) throw new ApiError(403, 'User suspended')
  if (existing) {
    if (existing.id !== userRow.defaultWorkspaceId) {
      await db.update(user).set({ defaultWorkspaceId: existing.id, updatedAt: new Date() }).where(eq(user.id, userId))
    }
    return existing
  }

  const handle = userRow.handle ?? (await allocateUniqueHandle(await getHandleCandidate(userId)))
  const name = defaultWorkspaceName(userRow.name, handle)
  return createWorkspace(userId, name, handle, userRow)
}

export async function createWorkspaceForUser(userId: string, inputName: string, inputHandle?: string | null) {
  const name = sanitizeEntryName(inputName, 'New Workspace')
  const handle = inputHandle ? normalizeHandle(inputHandle) : await allocateUniqueHandle(name)
  const workspace = await createWorkspace(userId, name, handle)
  return { ...workspace, accessKind: 'member' as const, role: 'owner' as const }
}

async function createWorkspace(userId: string, name: string, handle: string, personal?: { handle: string | null }) {
  const limit = personal ? undefined : deployment.workspaceCreationLimit?.(userId)
  // The same decision runs before planning and inside D1's atomic write batch.
  // Only a change to the outcome can invalidate a creation.
  const decision = sql<string>`case
    when ${user.suspendedAt} is not null then 'unavailable'
    ${personal ? sql`when ${exists(personalWorkspaceQuery(userId))} then 'existing'
      when ${user.handle} is not ${personal.handle} then 'changed'` : sql.empty()}
    ${limit ? sql`when ${limit.reached} then 'limit'` : sql.empty()}
    when ${handleTaken(handle, personal ? { userId } : undefined)} then 'taken'
    else 'ready' end`
  const now = new Date().toISOString()
  const workspace = {
    id: crypto.randomUUID(),
    createdByUserId: userId,
    handle,
    name,
    image: null,
    suspendedAt: null,
    suspendedByUserId: null,
    suspensionReason: null,
    config: {},
    default: !!personal,
    createdAt: now,
    updatedAt: now,
  }

  try {
    const concurrent = await db.transaction(async tx => {
      const [account] = await tx.select({ status: decision }).from(user).where(eq(user.id, userId))
      const status = account?.status
      if (status === 'existing') {
        const existing = await personalWorkspace(userId, tx)
        if (!existing) throw new ApiError(409, 'Workspace changed. Try again.')
        return existing
      }
      if (status === 'changed') throw new ApiError(409, 'Handle changed. Try again.')
      if (status === 'limit' && limit) throw new ApiError(409, limit.message)
      if (status === 'taken') throw new ApiError(409, 'Handle is already taken')
      if (status !== 'ready') throw new ApiError(403, 'Account unavailable')

      await tx.insert(workspaces).values(workspace)
      await tx.insert(members).values({
        workspaceId: workspace.id,
        userId,
        role: 'owner',
        createdAt: now,
        updatedAt: now,
      })
      if (personal) {
        await tx.update(user).set({ handle, defaultWorkspaceId: workspace.id, updatedAt: new Date() })
          .where(eq(user.id, userId))
      }
      await insertFirstNote(tx, workspace.id, userActorRef(userId))
    })
    if (concurrent) return concurrent
  } catch (error) {
    if (!personal || !isUniqueViolation(error)) throw error
    const concurrent = await personalWorkspace(userId)
    if (concurrent) return concurrent
    throw error
  }

  return workspace
}

export async function leaveWorkspaceForUser(userId: string, workspaceId: string) {
  const userRow = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { defaultWorkspaceId: true },
  })

  if (!userRow) {
    throw new ApiError(404, 'User not found')
  }

  if (userRow.defaultWorkspaceId === workspaceId) {
    throw new ApiError(400, 'Cannot leave default workspace')
  }

  const membership = await db.query.members.findFirst({
    where: and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)),
    columns: { role: true, workspaceId: true },
  })

  if (!membership) {
    throw new ApiError(404, 'Workspace not found')
  }

  if (membership.role === 'owner') {
    throw new ApiError(400, 'Owners cannot leave a workspace')
  }

  await db
    .delete(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
  await invalidateCollabWorkspaceAccess({ workspaceId, userIds: [userId] })
  publishWorkspaceAccessInvalidation({
    workspaceId,
    userIds: [userId],
  })

  return { ok: true as const }
}
