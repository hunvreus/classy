import { and, eq } from 'drizzle-orm'
import { events, folders, invites, notes, shares } from '@/db/app-schema'
import { inList, insertBatches } from '@/db/lists'
import type { Transaction } from '@/db/operations'
import { actingUserRef, type ActorRef } from '@/server/actors'
import { eventRow, recordEvent } from '@/server/events/service'
import type { ResourceType } from '@/server/workspace/permissions'

type ShareEvent = {
  accessLevel: string
  actor: ActorRef
  email?: string | null
  granteeId?: string | null
  granteeType?: string | null
  inviteId?: string | null
  previousAccessLevel?: string | null
  resourceId: string
  resourceName: string | null
  resourceType: ResourceType
  type: 'share.created' | 'share.updated' | 'share.removed'
  workspaceId: string
}

export function recordShareEvent(input: ShareEvent) {
  return recordEvent(shareEvent(input))
}

function shareEvent(input: ShareEvent) {
  return {
    actor: input.actor,
    type: input.type,
    workspaceId: input.workspaceId,
    resource: { type: input.resourceType, id: input.resourceId },
    data: {
      accessLevel: input.accessLevel,
      email: input.email ?? null,
      granteeId: input.granteeId ?? null,
      granteeType: input.granteeType ?? 'user',
      inviteId: input.inviteId ?? null,
      previousAccessLevel: input.previousAccessLevel ?? null,
      resourceName: input.resourceName,
    },
  }
}

export async function revokeDelegatedAccess(tx: Transaction, workspaceId: string, userId: string, creatorId: string) {
  const delegated = and(eq(shares.workspaceId, workspaceId), eq(shares.createdByUserId, creatorId))
  const pending = and(eq(invites.workspaceId, workspaceId), eq(invites.invitedByUserId, creatorId))
  const grants = await tx.query.shares.findMany({ where: delegated })
  const invitations = await tx.query.invites.findMany({ where: pending })
  const revoked = [
    ...grants.map(row => ({ ...row, granteeId: row.granteeType === 'public' ? null : row.granteeId })),
    ...invitations.map(row => ({ ...row, inviteId: row.id })),
  ]

  const actor = actingUserRef(userId)
  for (const resourceType of ['note', 'folder'] as const) {
    const rows = revoked.filter(row => row.resourceType === resourceType)
    if (!rows.length) continue
    const table = resourceType === 'note' ? notes : folders
    const targets = await tx.select({ id: table.id, name: table.name }).from(table)
      .where(and(eq(table.workspaceId, workspaceId), inList(table.id, rows.map(row => row.resourceId))))
    const names = new Map(targets.map(target => [target.id, target.name]))
    const activity = rows.map(row => eventRow(shareEvent({
      ...row, actor, resourceType, resourceName: names.get(row.resourceId) ?? null, type: 'share.removed',
    })))
    for (const batch of insertBatches(events, activity)) await tx.insert(events).values(batch)
  }

  await tx.delete(shares).where(delegated)
  await tx.delete(invites).where(pending)
}
