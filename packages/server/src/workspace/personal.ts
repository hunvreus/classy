import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { members, workspaces } from '@/db/app-schema'

// Membership alone does not identify a personal workspace. A user can also
// belong to another owner's default workspace.
export function personalWorkspaceQuery(userId: string, reader: Pick<typeof db, 'select'> = db) {
  return reader
    .select({ workspace: workspaces })
    .from(workspaces)
    .innerJoin(members, and(eq(members.workspaceId, workspaces.id), eq(members.userId, userId)))
    .where(and(eq(workspaces.default, true), eq(workspaces.createdByUserId, userId), eq(members.role, 'owner')))
    .limit(1)
}

export async function personalWorkspace(userId: string, reader: Pick<typeof db, 'select'> = db) {
  const [row] = await personalWorkspaceQuery(userId, reader)
  return row?.workspace
}
