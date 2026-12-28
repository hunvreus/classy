import { recordMemberView } from './note-views'
import { and, desc, eq, notInArray } from 'drizzle-orm'

import type { Transaction } from '@/db/operations'
import { db } from '@/db'
import { members, visits, workspaces } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { assertResourceWorkspace } from '@/server/workspace/metadata'
import {
  getWorkspaceMembership,
  requireFolderAccess,
  requireNotePermission,
} from '@/server/workspace/permissions'

export type VisitResourceType = 'workspace' | 'folder' | 'note'
export type VisitRow = typeof visits.$inferSelect

const MAX_WORKSPACE_VISITS = 10

/**
 * Records a deduped recent resource visit for a user and prunes that user's
 * workspace recents to the latest 10 rows.
 */
export async function recordVisitForUser(
  userId: string,
  workspaceId: string,
  resourceType: VisitResourceType,
  resourceId: string,
) {
  await db.transaction(async tx => {
    const member = await assertVisitAccess(tx, userId, workspaceId, resourceType, resourceId)

    const now = new Date().toISOString()
    await tx
      .insert(visits)
      .values({
        id: crypto.randomUUID(),
        userId,
        workspaceId,
        resourceType,
        resourceId,
        visitedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          visits.userId,
          visits.workspaceId,
          visits.resourceType,
          visits.resourceId,
        ],
        set: {
          visitedAt: now,
        },
      })

    await pruneWorkspaceVisits(tx, userId, workspaceId)
    if (member && resourceType === 'note') await recordMemberView(userId, workspaceId, resourceId, now, tx)
  })
}

export async function lastVisit(userId: string) {
  const [row] = await db.select({
    visit: visits,
    handle: workspaces.handle,
    suspendedAt: workspaces.suspendedAt,
    member: members.userId,
  }).from(visits)
    .innerJoin(workspaces, eq(visits.workspaceId, workspaces.id))
    .leftJoin(members, and(eq(members.workspaceId, visits.workspaceId), eq(members.userId, userId)))
    .where(eq(visits.userId, userId))
    .orderBy(desc(visits.visitedAt))
    .limit(1)
  return row
}

export async function listWorkspaceVisits(userId: string, workspaceId: string, limit = 20) {
  return db.query.visits.findMany({
    where: and(eq(visits.userId, userId), eq(visits.workspaceId, workspaceId)),
    orderBy: [desc(visits.visitedAt)],
    limit,
  })
}

export async function deleteResourceVisits(
  resourceType: VisitResourceType, resourceId: string, writer: Pick<typeof db, 'delete'> = db,
) {
  await writer
    .delete(visits)
    .where(and(eq(visits.resourceType, resourceType), eq(visits.resourceId, resourceId)))
}

async function assertVisitAccess(
  tx: Transaction,
  userId: string,
  workspaceId: string,
  resourceType: VisitResourceType,
  resourceId: string,
) {
  if (resourceType === 'workspace') {
    if (resourceId !== workspaceId) {
      throw new ApiError(400, 'Invalid visit resource')
    }

    const membership = await getWorkspaceMembership(userId, workspaceId, tx)
    if (!membership) {
      throw new ApiError(404, 'Workspace not found')
    }
    return
  }

  if (resourceType === 'note') {
    const { note, role } = await requireNotePermission(userId, resourceId, 'view', { reader: tx })
    assertResourceWorkspace(note.workspaceId, workspaceId, 'Note not found')
    return role
  }

  const { folder } = await requireFolderAccess(userId, resourceId, 'view', { reader: tx })
  assertResourceWorkspace(folder.workspaceId, workspaceId, 'Folder not found')
}

async function pruneWorkspaceVisits(tx: Transaction, userId: string, workspaceId: string) {
  const scope = and(eq(visits.userId, userId), eq(visits.workspaceId, workspaceId))
  const recent = tx.select({ id: visits.id }).from(visits).where(scope)
    .orderBy(desc(visits.visitedAt), desc(visits.id)).limit(MAX_WORKSPACE_VISITS)
  await tx.delete(visits).where(and(scope, notInArray(visits.id, recent)))
}
