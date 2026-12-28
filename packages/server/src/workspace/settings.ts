import type { FileBase, LinkPath, LinkSyntax } from '@classy/contracts/workspace-config'
import { deployment } from '@/server/deployment'
import { and, eq, sql } from 'drizzle-orm'

import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { members, workspaces, type WorkspaceConfig } from '@/db/app-schema'
import { filePathIssue, normalizedFilePath } from '@/lib/workspace/file-path'
import { defaultAllowedFileCategories, type AllowedFileCategories } from '@/lib/workspace/file-types'
import { sanitizeEntryName } from '@/lib/workspace/names'
import { normalizeHandle, requireAvailableHandle } from './handle'
import { ApiError } from '@/server/api'
import { deleteAvatarByUrl } from '@/server/avatars/service'
import { invalidateCollabWorkspaceAccess } from '@/server/collab/invalidation'
import { revokeDelegatedAccess } from '@/server/shares/activity'
import { invalidateWorkspaceEntries, publishWorkspaceEvent } from './events'
import { publishWorkspaceAccessInvalidation } from '@/server/events/access'
import { reindexWorkspaceRefs } from '@/server/refs/service'
import {
  changePendingInvite,
  grantWorkspaceAccessByEmail,
  listPendingInvites,
  normalizeEmail,
  type WorkspaceInviteRole,
} from '@/server/invites/service'
import {
  canManageWorkspace,
  normalizeWorkspaceRole,
  requireWorkspaceMembership,
  requireWorkspaceRole,
  type WorkspaceRole,
} from '@/server/workspace/permissions'

type InviteRole = WorkspaceInviteRole

export async function getWorkspaceSettingsForUser(userId: string, workspaceId: string) {
  const membership = await requireWorkspaceMembership(userId, workspaceId)
  const canManage = canManageWorkspace(membership.role)

  const membersRows = canManage
    ? await db
      .select({
        createdAt: members.createdAt,
        email: user.email,
        handle: user.handle,
        id: user.id,
        image: user.image,
        name: user.name,
        role: members.role,
        updatedAt: members.updatedAt,
      })
      .from(members)
      .innerJoin(user, eq(user.id, members.userId))
      .where(eq(members.workspaceId, membership.workspace.id))
      .orderBy(sql`case when ${members.role} = 'owner' then 0 else 1 end`, sql`${user.name} asc`)
    : []

  const inviteRows = canManage
    ? await listPendingInvites(membership.workspace.id, 'workspace', membership.workspace.id)
    : []

  return {
    invites: inviteRows.map((invite) => ({
      createdAt: invite.createdAt,
      email: invite.email,
      expiresAt: invite.expiresAt,
      id: invite.id,
      invitedByUserId: invite.invitedByUserId,
      role: normalizeInviteRole(invite.accessLevel),
      status: 'pending' as const,
      updatedAt: invite.updatedAt,
    })),
    members: membersRows.map((row) => ({
      createdAt: row.createdAt,
      email: row.email,
      handle: row.handle,
      id: row.id,
      image: row.image,
      name: row.name,
      role: normalizeWorkspaceRole(row.role),
      status: 'active' as const,
      updatedAt: row.updatedAt,
    })),
    role: membership.role,
    workspace: membership.workspace,
  }
}

export async function updateWorkspaceSettingsForUser(
  userId: string,
  workspaceId: string,
  input: {
    config?: WorkspaceConfig
    handle?: string | null
    image?: string | null
    name?: string
  },
) {
  const { oldImage, reindex, grantChanged } = await db.transaction(async tx => {
    const membership = await requireWorkspaceMembership(userId, workspaceId, tx)
    const updatesProfile = input.handle !== undefined || input.image !== undefined || input.name !== undefined
    const updatesConfig = input.config !== undefined

    if (updatesProfile) {
      requireOwnerPermission(membership.role)
    }
    if (updatesConfig) {
      requireManagePermission(membership.role)
    }

    const current = membership.workspace
    const nextName = input.name === undefined ? undefined : sanitizeEntryName(input.name, 'Workspace')
    const nextImage = input.image === undefined ? current.image : normalizeOptionalString(input.image)
    const nextConfig = input.config === undefined
      ? current.config
      : normalizeWorkspaceConfig(current.config, input.config)

    const nextHandle = input.handle === undefined ? current.handle : normalizeHandle(input.handle)
    if (nextHandle !== current.handle) {
      if (current.default) throw new ApiError(400, 'Default workspace handle is managed from account settings')
      await requireAvailableHandle(nextHandle, tx)
    }

    await tx
      .update(workspaces)
      .set({
        handle: nextHandle,
        image: nextImage,
        name: nextName,
        config: nextConfig,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(workspaces.id, current.id))
    return {
      oldImage: current.image !== nextImage ? current.image : null,
      grantChanged: current.handle !== nextHandle || JSON.stringify(current.config) !== JSON.stringify(nextConfig),
      reindex: current.config.links?.path !== nextConfig.links?.path,
    }
  })

  if (grantChanged) invalidateWorkspaceEntries(workspaceId)
  if (oldImage) await deleteAvatarByUrl(oldImage)
  if (reindex) await reindexWorkspaceRefs(workspaceId)
  return getWorkspaceSettingsForUser(userId, workspaceId)
}

function normalizeWorkspaceConfig(current: WorkspaceConfig, patch: WorkspaceConfig): WorkspaceConfig {
  const next: WorkspaceConfig = {
    ...current,
  }

  if (patch.localSync !== undefined) next.localSync = patch.localSync
  if (patch.integrations) next.integrations = patch.integrations
  if (patch.files !== undefined) {
    const base = patch.files.base === undefined
      ? normalizeFileBase(current.files?.base ?? 'note-folder')
      : normalizeFileBase(patch.files.base)
    next.files = {
      allowed: normalizeAllowedFileCategories(patch.files.allowed, current.files?.allowed),
      base,
      path: normalizeFilePath(
        patch.files.path === undefined ? current.files?.path : patch.files.path,
      ),
    }
  }

  if (patch.links !== undefined) {
    next.links = {
      path: patch.links.path === undefined
        ? normalizeLinkPath(current.links?.path ?? 'absolute')
        : normalizeLinkPath(patch.links.path),
      syntax: patch.links.syntax === undefined
        ? normalizeLinkSyntax(current.links?.syntax ?? 'wikilink')
        : normalizeLinkSyntax(patch.links.syntax),
    }
  }

  return next
}

function normalizeAllowedFileCategories(
  patch: Partial<AllowedFileCategories> | undefined,
  current: Partial<AllowedFileCategories> | undefined,
): AllowedFileCategories {
  return {
    ...defaultAllowedFileCategories,
    ...current,
    ...patch,
  }
}

function normalizeFileBase(value: string | undefined): FileBase {
  if (value === 'note-folder' || value === 'workspace-root') {
    return value
  }

  throw new ApiError(400, 'Invalid file base')
}

function normalizeLinkPath(value: string | undefined): LinkPath {
  if (value === 'absolute' || value === 'relative' || value === 'shortest') {
    return value
  }

  throw new ApiError(400, 'Invalid link path')
}

function normalizeLinkSyntax(value: string | undefined): LinkSyntax {
  if (value === 'markdown' || value === 'wikilink') {
    return value
  }

  throw new ApiError(400, 'Invalid link syntax')
}

function normalizeFilePath(value: string | null | undefined) {
  const path = normalizedFilePath(String(value ?? ''))
  switch (filePathIssue(path)) {
    case 'length': throw new ApiError(400, 'File path is too long')
    case 'relative': throw new ApiError(400, 'File path must be relative and slash-separated')
    case 'empty':
    case 'name': throw new ApiError(400, 'File path contains an invalid segment')
    case null: return path || null
  }
}

export async function inviteWorkspaceMemberForUser(
  userId: string,
  workspaceId: string,
  input: { email: string; role: InviteRole },
) {
  const role = normalizeInviteRole(input.role)
  const email = normalizeEmail(input.email)

  const now = new Date()
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
  await grantWorkspaceAccessByEmail({
    workspaceId,
    email,
    role,
    invitedByUserId: userId,
    expiresAt,
  })

  return {
    ok: true as const,
  }
}

export async function revokeWorkspaceInviteForUser(userId: string, workspaceId: string, inviteId: string) {
  await changePendingInvite(userId, { workspaceId, resourceType: 'workspace', resourceId: workspaceId }, inviteId, null)
  return { ok: true as const }
}

export async function removeWorkspaceMemberForUser(userId: string, workspaceId: string, memberId: string, revokeDelegated = false) {
  await db.transaction(async tx => {
    const membership = (id: string) => and(eq(members.workspaceId, workspaceId), eq(members.userId, id))
    await requireWorkspaceRole(userId, workspaceId, ['admin', 'owner'], tx)
    const target = await tx.query.members.findFirst({ where: membership(memberId), columns: { role: true } })
    if (!target) throw new ApiError(404, 'Member not found')
    if (normalizeWorkspaceRole(target.role) === 'owner') throw new ApiError(403, 'Owner cannot be removed')

    if (revokeDelegated) await revokeDelegatedAccess(tx, workspaceId, userId, memberId)
    await tx.delete(members).where(membership(memberId))
  })

  const scope = revokeDelegated ? { workspaceId } : { workspaceId, userIds: [memberId] }
  await invalidateCollabWorkspaceAccess(scope)
  publishWorkspaceAccessInvalidation(scope)
  if (revokeDelegated) publishWorkspaceEvent({ type: 'activity.invalidate', workspaceId })

  return { ok: true as const }
}

export async function deleteWorkspaceForUser(userId: string, workspaceId: string) {
  await db.transaction(async tx => {
    const membership = await requireWorkspaceMembership(userId, workspaceId, tx)
    if (membership.workspace.default) throw new ApiError(400, 'Cannot delete default workspace')
    if (membership.role !== 'owner') throw new ApiError(403, 'Only owners can delete workspace')
    await deployment.beforeWorkspaceDelete?.(workspaceId, tx)
    await tx.delete(workspaces).where(eq(workspaces.id, workspaceId))
  })
  await invalidateCollabWorkspaceAccess({ workspaceId })
  publishWorkspaceAccessInvalidation({ workspaceId })
  return { ok: true as const }
}

export async function updateWorkspaceMemberRoleForUser(
  userId: string,
  workspaceId: string,
  memberId: string,
  role: Exclude<WorkspaceRole, 'owner'>,
) {
  const changed = await db.transaction(async tx => {
    await requireWorkspaceRole(userId, workspaceId, ['admin', 'owner'], tx)
    const where = and(eq(members.workspaceId, workspaceId), eq(members.userId, memberId))
    const target = await tx.query.members.findFirst({ where, columns: { role: true } })
    if (!target) throw new ApiError(404, 'Member not found')
    const current = normalizeWorkspaceRole(target.role)
    const next = normalizeAssignableWorkspaceRole(role)
    if (current === next) return false
    if (current === 'owner') throw new ApiError(403, 'Owner role cannot be changed')
    await tx.update(members).set({ role: next, updatedAt: new Date().toISOString() }).where(where)
    return true
  })
  if (changed) {
    const scope = { workspaceId, userIds: [memberId] }
    await invalidateCollabWorkspaceAccess(scope)
    publishWorkspaceAccessInvalidation(scope)
  }
  return { ok: true as const }
}

export async function updateWorkspaceInviteRoleForUser(
  userId: string,
  workspaceId: string,
  inviteId: string,
  role: InviteRole,
) {
  const target = { workspaceId, resourceType: 'workspace', resourceId: workspaceId } as const
  await changePendingInvite(userId, target, inviteId, normalizeInviteRole(role))
  return { ok: true as const }
}

function requireManagePermission(role: WorkspaceRole) {
  if (canManageWorkspace(role)) {
    return
  }

  throw new ApiError(403, 'Forbidden')
}

function requireOwnerPermission(role: WorkspaceRole) {
  if (role === 'owner') {
    return
  }

  throw new ApiError(403, 'Only owners can update workspace profile')
}

function normalizeInviteRole(role: string): InviteRole {
  if (role === 'admin' || role === 'member') {
    return role
  }
  throw new ApiError(400, 'Invalid invite role')
}

function normalizeAssignableWorkspaceRole(role: string): Exclude<WorkspaceRole, 'owner'> {
  if (role === 'admin' || role === 'member') {
    return role
  }
  throw new ApiError(400, 'Invalid workspace role')
}

function normalizeOptionalString(value: string | null) {
  if (value === null) {
    return null
  }

  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}
