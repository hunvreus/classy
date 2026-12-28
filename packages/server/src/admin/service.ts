import { ilike } from '@/db/operations'
import { count, desc, eq, inArray, or } from 'drizzle-orm'

import { db } from '@/db'
import { auditEvents, files, folders, members, notes, workspaces } from '@/db/app-schema'
import { session, user } from '@/db/auth-schema'
import { ApiError } from '@/server/api-error'

export type AdminActor = {
  emailVerified: boolean
  email: string
  id: string
}

export type AdminUserRow = {
  createdAt: string
  defaultWorkspaceId: string | null
  email: string
  emailVerified: boolean
  handle: string | null
  id: string
  image: string | null
  isSuperadmin: boolean
  name: string
  suspendedAt: string | null
  suspensionReason: string | null
  teamCount: number
  updatedAt: string
}

export type AdminWorkspaceRow = {
  createdAt: string
  fileCount: number
  folderCount: number
  handle: string
  id: string
  isProtectedSuperadminDefault: boolean
  memberCount: number
  name: string
  noteCount: number
  ownerEmail: string | null
  ownerImage: string | null
  ownerName: string | null
  suspendedAt: string | null
  suspensionReason: string | null
  updatedAt: string
}

export type AdminAuditEventRow = {
  action: string
  actorAgentId: string | null
  actorEmail: string | null
  actorKind: string
  actorUserId: string | null
  createdAt: string
  id: string
  ipAddress: string | null
  reason: string | null
  requestId: string | null
  scopeId: string | null
  scopeType: string
  source: string
  status: string
  targetDisplay: string | null
  targetId: string | null
  targetType: string | null
  userAgent: string | null
}

function superadminEmails() {
  return new Set(
    (process.env.SUPERADMIN_EMAILS ?? process.env.SUPERADMIN_EMAIL ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  )
}

export function isSuperadminEmail(email: string | null | undefined) {
  if (!email) {
    return false
  }

  return superadminEmails().has(email.trim().toLowerCase())
}

export function assertSuperadmin(actor: AdminActor) {
  if (!actor.emailVerified || !isSuperadminEmail(actor.email)) {
    throw new ApiError(403, 'Forbidden')
  }
}

export async function assertUserActive(userId: string) {
  const row = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { suspendedAt: true },
  })

  if (!row) throw new ApiError(401, 'Account no longer exists')
  if (row.suspendedAt) {
    await db.delete(session).where(eq(session.userId, userId))
    throw new ApiError(403, 'User suspended')
  }
}

export function assertWorkspaceActive(workspace: Pick<typeof workspaces.$inferSelect, 'suspendedAt'>) {
  if (workspace.suspendedAt) {
    throw new ApiError(403, 'Workspace suspended')
  }
}

export async function listAdminUsers(actor: AdminActor, input: { query?: string }) {
  assertSuperadmin(actor)
  const query = input.query?.trim()

  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      handle: user.handle,
      image: user.image,
      emailVerified: user.emailVerified,
      defaultWorkspaceId: user.defaultWorkspaceId,
      suspendedAt: user.suspendedAt,
      suspensionReason: user.suspensionReason,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      teamCount: count(members.workspaceId),
    })
    .from(user)
    .leftJoin(members, eq(members.userId, user.id))
    .where(query
      ? or(
          ilike(user.email, `%${query}%`),
          ilike(user.name, `%${query}%`),
          ilike(user.handle, `%${query}%`),
          ilike(user.id, `%${query}%`),
        )
      : undefined)
    .groupBy(
      user.id,
      user.name,
      user.email,
      user.handle,
      user.image,
      user.emailVerified,
      user.defaultWorkspaceId,
      user.suspendedAt,
      user.suspensionReason,
      user.createdAt,
      user.updatedAt,
    )
    .orderBy(desc(user.createdAt))
    .limit(100)

  return rows.map((row): AdminUserRow => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    isSuperadmin: isSuperadminEmail(row.email),
    suspendedAt: row.suspendedAt ? row.suspendedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    teamCount: Number(row.teamCount),
  }))
}

export async function listAdminWorkspaces(actor: AdminActor, input: { query?: string }) {
  assertSuperadmin(actor)
  const query = input.query?.trim()

  const workspaceRows = await db
    .select({
      workspace: workspaces,
      ownerName: user.name,
      ownerEmail: user.email,
      ownerImage: user.image,
    })
    .from(workspaces)
    .leftJoin(user, eq(user.id, workspaces.createdByUserId))
    .where(query
      ? or(
          ilike(workspaces.name, `%${query}%`),
          ilike(workspaces.handle, `%${query}%`),
          ilike(workspaces.id, `%${query}%`),
          ilike(user.email, `%${query}%`),
        )
      : undefined)
    .orderBy(desc(workspaces.createdAt))
    .limit(100)

  if (workspaceRows.length === 0) {
    return []
  }

  const workspaceIds = workspaceRows.map((row) => row.workspace.id)
  const [memberCounts, noteCounts, folderCounts, fileCounts] = await Promise.all([
    countMembersByWorkspace(workspaceIds),
    countNotesByWorkspace(workspaceIds),
    countFoldersByWorkspace(workspaceIds),
    countFilesByWorkspace(workspaceIds),
  ])

  return workspaceRows.map(({ workspace, ownerEmail, ownerImage, ownerName }): AdminWorkspaceRow => ({
    id: workspace.id,
    name: workspace.name,
    handle: workspace.handle,
    isProtectedSuperadminDefault: workspace.default && isSuperadminEmail(ownerEmail),
    ownerEmail,
    ownerImage,
    ownerName,
    memberCount: memberCounts.get(workspace.id) ?? 0,
    noteCount: noteCounts.get(workspace.id) ?? 0,
    folderCount: folderCounts.get(workspace.id) ?? 0,
    fileCount: fileCounts.get(workspace.id) ?? 0,
    suspendedAt: workspace.suspendedAt,
    suspensionReason: workspace.suspensionReason,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }))
}

export async function listAdminAuditEvents(actor: AdminActor, input: { query?: string }) {
  assertSuperadmin(actor)
  const query = input.query?.trim()

  const rows = await db
    .select({
      id: auditEvents.id,
      actorKind: auditEvents.actorKind,
      actorUserId: auditEvents.actorUserId,
      actorAgentId: auditEvents.actorAgentId,
      actorEmail: auditEvents.actorEmail,
      status: auditEvents.status,
      source: auditEvents.source,
      action: auditEvents.action,
      scopeType: auditEvents.scopeType,
      scopeId: auditEvents.scopeId,
      targetType: auditEvents.targetType,
      targetId: auditEvents.targetId,
      targetDisplay: auditEvents.targetDisplay,
      reason: auditEvents.reason,
      ipAddress: auditEvents.ipAddress,
      userAgent: auditEvents.userAgent,
      requestId: auditEvents.requestId,
      createdAt: auditEvents.createdAt,
    })
    .from(auditEvents)
    .where(query
      ? or(
          ilike(auditEvents.actorEmail, `%${query}%`),
          ilike(auditEvents.action, `%${query}%`),
          ilike(auditEvents.source, `%${query}%`),
          ilike(auditEvents.scopeType, `%${query}%`),
          ilike(auditEvents.scopeId, `%${query}%`),
          ilike(auditEvents.targetType, `%${query}%`),
          ilike(auditEvents.targetId, `%${query}%`),
          ilike(auditEvents.targetDisplay, `%${query}%`),
          ilike(auditEvents.reason, `%${query}%`),
        )
      : undefined)
    .orderBy(desc(auditEvents.createdAt))
    .limit(100)

  return rows.map((row): AdminAuditEventRow => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }))
}

async function countMembersByWorkspace(workspaceIds: Array<string>) {
  const rows = await db
    .select({ workspaceId: members.workspaceId, count: count() })
    .from(members)
    .where(inArray(members.workspaceId, workspaceIds))
    .groupBy(members.workspaceId)

  return new Map(rows.map((row) => [row.workspaceId, Number(row.count)]))
}

async function countNotesByWorkspace(workspaceIds: Array<string>) {
  const rows = await db
    .select({ workspaceId: notes.workspaceId, count: count() })
    .from(notes)
    .where(inArray(notes.workspaceId, workspaceIds))
    .groupBy(notes.workspaceId)

  return new Map(rows.map((row) => [row.workspaceId, Number(row.count)]))
}

async function countFoldersByWorkspace(workspaceIds: Array<string>) {
  const rows = await db
    .select({ workspaceId: folders.workspaceId, count: count() })
    .from(folders)
    .where(inArray(folders.workspaceId, workspaceIds))
    .groupBy(folders.workspaceId)

  return new Map(rows.map((row) => [row.workspaceId, Number(row.count)]))
}

async function countFilesByWorkspace(workspaceIds: Array<string>) {
  const rows = await db
    .select({ workspaceId: files.workspaceId, count: count() })
    .from(files)
    .where(inArray(files.workspaceId, workspaceIds))
    .groupBy(files.workspaceId)

  return new Map(rows.map((row) => [row.workspaceId, Number(row.count)]))
}
