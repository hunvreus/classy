import { eq, inArray } from 'drizzle-orm'

import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { files, folders, invites, members, notes, shares, visits, workspaces } from '@/db/app-schema'

export const now = '2026-01-01T00:00:00.000Z'

let sequence = 0
const runId = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`

export function id(prefix: string) {
  sequence += 1
  return `${prefix}-${runId}-${sequence}`
}

export async function insertUser(input: Partial<typeof user.$inferInsert> = {}) {
  const row = {
    id: input.id ?? id('user'),
    name: input.name ?? 'Test User',
    email: input.email ?? `${id('email')}@example.com`,
    handle: input.handle ?? null,
    defaultWorkspaceId: input.defaultWorkspaceId ?? null,
    emailVerified: input.emailVerified ?? true,
    image: input.image ?? null,
    createdAt: input.createdAt ?? new Date(now),
    updatedAt: input.updatedAt ?? new Date(now),
  }

  await db.insert(user).values(row)
  return row
}

export async function insertWorkspace(ownerId: string, input: Partial<typeof workspaces.$inferInsert> = {}) {
  const workspace = {
    id: input.id ?? id('workspace'),
    createdByUserId: input.createdByUserId ?? ownerId,
    handle: input.handle ?? id('workspace-handle'),
    name: input.name ?? 'Test Workspace',
    image: input.image ?? null,
    config: input.config ?? {},
    default: input.default ?? false,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }

  await db.insert(workspaces).values(workspace)
  return workspace
}

export async function insertMember(workspaceId: string, userId: string, role = 'member') {
  const row = { workspaceId, userId, role, createdAt: now, updatedAt: now }
  await db.insert(members).values(row)
  return row
}

export async function insertFolder(workspaceId: string, input: Partial<typeof folders.$inferInsert> = {}) {
  const folder = {
    id: input.id ?? id('folder'),
    workspaceId,
    name: input.name ?? 'Folder',
    parentFolderId: input.parentFolderId ?? null,
    deletedAt: input.deletedAt ?? null,
    deletedBy: input.deletedBy ?? null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }

  await db.insert(folders).values(folder)
  return folder
}

export async function insertNote(workspaceId: string, input: Partial<typeof notes.$inferInsert> = {}) {
  const note = {
    id: input.id ?? id('note'),
    workspaceId,
    name: input.name ?? 'Note',
    locked: input.locked ?? false,
    parentFolderId: input.parentFolderId ?? null,
    content: input.content ?? '# Note',
    deletedAt: input.deletedAt ?? null,
    deletedBy: input.deletedBy ?? null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }

  await db.insert(notes).values(note)
  return note
}

export async function insertFile(workspaceId: string, input: Partial<typeof files.$inferInsert> = {}) {
  const file = {
    id: input.id ?? id('file'),
    workspaceId,
    parentFolderId: input.parentFolderId ?? null,
    name: input.name ?? 'File.png',
    path: input.path ?? input.name ?? 'File.png',
    kind: input.kind ?? 'image',
    mimeType: input.mimeType ?? 'image/png',
    size: input.size ?? 1,
    storageKey: input.storageKey ?? `${workspaceId}/${input.path ?? input.name ?? 'File.png'}`,
    state: input.state ?? 'ready',
    createdByUserId: input.createdByUserId ?? id('user'),
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  }

  await db.insert(files).values(file)
  return file
}

export async function insertShare(input: Partial<typeof shares.$inferInsert> & Pick<typeof shares.$inferInsert, 'workspaceId' | 'resourceType' | 'resourceId' | 'granteeType' | 'granteeId' | 'accessLevel' | 'createdByUserId'>) {
  const row = {
    id: input.id ?? id('share'),
    workspaceId: input.workspaceId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    granteeType: input.granteeType,
    granteeId: input.granteeId,
    accessLevel: input.accessLevel,
    createdByUserId: input.createdByUserId,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }

  await db.insert(shares).values(row)
  return row
}

export async function insertInvite(input: Partial<typeof invites.$inferInsert> & Pick<typeof invites.$inferInsert, 'workspaceId' | 'resourceType' | 'resourceId' | 'email' | 'accessLevel' | 'invitedByUserId'>) {
  const row = {
    id: input.id ?? id('invite'),
    workspaceId: input.workspaceId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    email: input.email,
    accessLevel: input.accessLevel,
    invitedByUserId: input.invitedByUserId,
    expiresAt: input.expiresAt ?? null,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  }

  await db.insert(invites).values(row)
  return row
}

export async function insertVisit(input: Partial<typeof visits.$inferInsert> & Pick<typeof visits.$inferInsert, 'userId' | 'workspaceId' | 'resourceType' | 'resourceId'>) {
  const row = {
    id: input.id ?? id('visit'),
    userId: input.userId,
    workspaceId: input.workspaceId,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    visitedAt: input.visitedAt ?? now,
  }

  await db.insert(visits).values(row)
  return row
}

export async function deleteRows(ids: { userIds?: string[]; workspaceIds?: string[] }) {
  if (ids.workspaceIds?.length) {
    await db.delete(workspaces).where(inArray(workspaces.id, ids.workspaceIds))
  }

  if (ids.userIds?.length) {
    await db.delete(user).where(inArray(user.id, ids.userIds))
  }
}

export async function findShare(id: string) {
  return db.query.shares.findFirst({ where: eq(shares.id, id) })
}
