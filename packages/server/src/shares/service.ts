import { inList } from '@/db/lists'
import { and, eq } from 'drizzle-orm'

import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { members, shares } from '@/db/app-schema'
import { actingUserRef as userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import { invalidateCollabResourceAccess } from '@/server/collab/invalidation'
import { publishResourceAccessInvalidation } from '@/server/events/access'
import { buildAppUrl } from '@/server/invites/email'
import {
  changePendingInvite,
  grantResourceAccessByEmail,
  listPendingInvites,
} from '@/server/invites/service'
import { recordShareEvent } from './activity'
import {
  normalizeAccessLevel,
  requireShareAccess,
  type AccessLevel,
  type ResourceType,
} from '@/server/workspace/permissions'

export type PublicAccessLevel = 'off' | Exclude<AccessLevel, 'full_access'>

export type ResourceSharesView = {
  resourceType: ResourceType
  resourceId: string
  url: string
  workspaceId: string
  workspace: {
    id: string
    name: string
    image: string | null
  }
  publicAccess: PublicAccessLevel
  shares: Array<{
    id: string
    granteeId: string
    accessLevel: AccessLevel
    ignored: boolean
    createdByUserId: string
    createdAt: string
    updatedAt: string
    user: {
      id: string
      email: string
      name: string
      handle: string | null
      image: string | null
    }
  }>
  invites: Array<{
    id: string
    email: string
    accessLevel: AccessLevel
    invitedByUserId: string
    createdAt: string
    updatedAt: string
  }>
}

const PUBLIC_GRANTEE_TYPE = 'public'
const PUBLIC_GRANTEE_ID = '*'
const USER_GRANTEE_TYPE = 'user'
type ShareUser = {
  id: string
  email: string
  name: string
  handle: string | null
  image: string | null
}

function normalizePublicAccessLevel(level: AccessLevel | 'off'): PublicAccessLevel {
  if (level === 'off') {
    return 'off'
  }

  return level === 'full_access' ? 'edit' : level
}

/**
 * Returns direct shares on a resource. Requires full_access on that resource.
 */
export async function listSharesForUser(userId: string, workspaceId: string, resourceType: ResourceType, resourceId: string): Promise<ResourceSharesView> {
  const resource = await requireShareAccess(userId, workspaceId, resourceType, resourceId)
  const rows = await db.query.shares.findMany({
    where: and(
      eq(shares.workspaceId, resource.workspaceId),
      eq(shares.resourceType, resourceType),
      eq(shares.resourceId, resourceId),
    ),
    orderBy: (table, { asc }) => [asc(table.createdAt)],
  })

  const userRows = rows.filter((row) => row.granteeType === USER_GRANTEE_TYPE)
  const granteeIds = Array.from(new Set(userRows.map((row) => row.granteeId)))
  const usersById = new Map<string, ShareUser>()
  const memberIds = new Set<string>()

  if (granteeIds.length > 0) {
    const [grantees, memberRows] = await Promise.all([
      db.query.user.findMany({
        where: inList(user.id, granteeIds),
        columns: {
          id: true,
          email: true,
          name: true,
          handle: true,
          image: true,
        },
      }),
      db.query.members.findMany({
        where: and(eq(members.workspaceId, resource.workspaceId), inList(members.userId, granteeIds)),
        columns: { userId: true },
      }),
    ])

    for (const row of grantees) {
      usersById.set(row.id, row)
    }

    for (const row of memberRows) {
      memberIds.add(row.userId)
    }
  }

  const publicRow = rows.find(
    (row) => row.granteeType === PUBLIC_GRANTEE_TYPE && row.granteeId === PUBLIC_GRANTEE_ID,
  )
  const inviteRows = await listPendingInvites(resource.workspaceId, resourceType, resourceId)

  const userShares = userRows
    .map((row) => {
      const grantee = usersById.get(row.granteeId)
      if (!grantee) {
        return null
      }

      return {
        id: row.id,
        granteeId: grantee.id,
        accessLevel: normalizeAccessLevel(row.accessLevel),
        ignored: memberIds.has(grantee.id),
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        user: {
          id: grantee.id,
          email: grantee.email,
          name: grantee.name,
          handle: grantee.handle,
          image: grantee.image,
        },
      }
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)

  return {
    resourceType,
    resourceId,
    url: buildAppUrl(resourcePath(resource.workspace.handle, resourceType, resourceId)),
    workspaceId: resource.workspaceId,
    workspace: {
      id: resource.workspace.id,
      name: resource.workspace.name,
      image: resource.workspace.image,
    },
    publicAccess: normalizePublicAccessLevel(publicRow ? normalizeAccessLevel(publicRow.accessLevel) : 'off'),
    shares: userShares,
    invites: inviteRows.map((invite) => ({
      id: invite.id,
      email: invite.email,
      accessLevel: normalizeAccessLevel(invite.accessLevel),
      invitedByUserId: invite.invitedByUserId,
      createdAt: invite.createdAt,
      updatedAt: invite.updatedAt,
    })),
  }
}

/**
 * Creates or updates a user share on a resource by email. Requires full_access.
 */
export async function upsertUserShareForUser(
  userId: string,
  workspaceId: string,
  resourceType: ResourceType,
  resourceId: string,
  input:
    | { email: string; accessLevel: AccessLevel }
    | { granteeId: string; accessLevel: AccessLevel }
    | { inviteId: string; accessLevel: AccessLevel },
) {
  const target = { workspaceId, resourceType, resourceId }
  if ('granteeId' in input) {
    await changeShare(userId, target, { type: 'user', id: input.granteeId }, input.accessLevel)
  } else if ('inviteId' in input) {
    await changeInvite(userId, target, input.inviteId, input.accessLevel)
  } else {
    const grant = await grantResourceAccessByEmail({ ...target, ...input, invitedByUserId: userId })
    await recordShareEvent({
      ...target,
      ...grant,
      actor: userActorRef(userId),
      accessLevel: input.accessLevel,
      type: grant.previousAccessLevel ? 'share.updated' : 'share.created',
    })
  }
  return listSharesForUser(userId, workspaceId, resourceType, resourceId)
}

type Target = { workspaceId: string; resourceType: ResourceType; resourceId: string }
type Grantee = { type: 'user'; id: string } | { type: 'public'; id: '*' }

async function changeShare(userId: string, target: Target, grantee: Grantee, level: AccessLevel | null) {
  const { workspaceId, resourceType, resourceId } = target
  const { resourceName, previous } = await db.transaction(async tx => {
    const { resourceName } = await requireShareAccess(userId, workspaceId, resourceType, resourceId, tx)
    if (level && grantee.type === 'user' && grantee.id === userId) {
      throw new ApiError(400, 'Your access can only be changed from workspace member settings')
    }
    const where = and(
      eq(shares.workspaceId, workspaceId), eq(shares.resourceType, resourceType), eq(shares.resourceId, resourceId),
      eq(shares.granteeType, grantee.type), eq(shares.granteeId, grantee.id),
    )
    const existing = await tx.query.shares.findFirst({ where, columns: { accessLevel: true } })
    const previous = existing?.accessLevel ?? null
    const now = new Date().toISOString()
    if (level === null) {
      if (existing) await tx.delete(shares).where(where)
    } else if (existing) {
      await tx.update(shares).set({ accessLevel: level, updatedAt: now }).where(where)
    } else if (grantee.type === 'public') {
      await tx.insert(shares).values({
        id: crypto.randomUUID(), ...target, granteeType: grantee.type, granteeId: grantee.id,
        accessLevel: level, createdByUserId: userId, createdAt: now, updatedAt: now,
      })
    } else {
      throw new ApiError(404, 'Share not found')
    }
    return { resourceName, previous }
  })

  const scope = grantee.type === 'user' ? { ...target, userIds: [grantee.id] } : target
  await invalidateCollabResourceAccess(scope)
  publishResourceAccessInvalidation(scope)
  const accessLevel = level ?? previous
  if (accessLevel && level !== previous) {
    await recordShareEvent({
      ...target, resourceName, accessLevel,
      actor: userActorRef(userId),
      granteeType: grantee.type,
      granteeId: grantee.type === 'user' ? grantee.id : null,
      previousAccessLevel: level ? previous : null,
      type: !level ? 'share.removed' : previous ? 'share.updated' : 'share.created',
    })
  }
  return { ok: true as const }
}

async function changeInvite(userId: string, target: Target, inviteId: string, accessLevel: AccessLevel | null) {
  const previous = await changePendingInvite(userId, target, inviteId, accessLevel)
  if (previous.previousAccessLevel !== accessLevel) {
    await recordShareEvent({
      ...target, inviteId,
      resourceName: previous.resourceName,
      email: previous.email,
      actor: userActorRef(userId),
      accessLevel: accessLevel ?? previous.previousAccessLevel,
      previousAccessLevel: accessLevel ? previous.previousAccessLevel : null,
      type: accessLevel ? 'share.updated' : 'share.removed',
    })
  }
  return { ok: true as const }
}

export function deleteUserShareForUser(
  userId: string, workspaceId: string, resourceType: ResourceType, resourceId: string, granteeId: string,
) {
  return changeShare(userId, { workspaceId, resourceType, resourceId }, { type: 'user', id: granteeId }, null)
}

export function revokeShareInviteForUser(
  userId: string, workspaceId: string, resourceType: ResourceType, resourceId: string, inviteId: string,
) {
  return changeInvite(userId, { workspaceId, resourceType, resourceId }, inviteId, null)
}

export function setPublicShareForUser(
  userId: string, workspaceId: string, resourceType: ResourceType, resourceId: string, accessLevel: PublicAccessLevel,
) {
  const grantee = { type: PUBLIC_GRANTEE_TYPE, id: PUBLIC_GRANTEE_ID } as const
  return changeShare(userId, { workspaceId, resourceType, resourceId }, grantee, accessLevel === 'off' ? null : accessLevel)
}

function resourcePath(workspaceHandle: string, resourceType: ResourceType, resourceId: string) {
  if (resourceType === 'note') {
    return `/${workspaceHandle}/notes/${resourceId}`
  }

  return `/${workspaceHandle}/folders/${resourceId}`
}
