import { and, eq, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { folders } from '@/db/app-schema'
import type { FileAsset } from '@/lib/workspace/types'
import type { AgentContext } from '@/server/agents/service'
import { withFileMetadata, withFileMetadataForViewer, type FileMetadata } from '@/server/workspace/metadata'
import { getWorkspaceMembership, type AccessLevel, type WorkspaceRole } from '@/server/workspace/permissions'
import {
  buildSharedResourceProjection, listSharedRowsForUser, type SharedResourceProjection,
} from '@/server/workspace/projection'
import { requireFileAccess, type FileRow } from './access'

type Viewer = { role: WorkspaceRole | null; accessLevel: AccessLevel }

function projectionFolders(workspaceId: string, includeDeleted: boolean) {
  return db.query.folders.findMany({
    where: and(eq(folders.workspaceId, workspaceId), includeDeleted ? undefined : isNull(folders.deletedAt)),
    columns: { id: true, name: true, parentFolderId: true },
  })
}

async function userProjection(userId: string, row: FileRow, viewer?: Viewer) {
  const access = viewer ?? await getWorkspaceMembership(userId, row.workspaceId)
  if (access?.role) return null
  const [folders, shares] = await Promise.all([
    projectionFolders(row.workspaceId, Boolean(row.deletedAt)),
    listSharedRowsForUser(userId, row.workspaceId),
  ])
  return buildSharedResourceProjection({ folders, shares, notes: [] })
}

async function agentProjection(context: AgentContext, workspaceId: string) {
  const grants = context.grants.filter(grant => grant.workspaceId === workspaceId)
  if (grants.some(grant => grant.scopeType === 'workspace')) return null
  return buildSharedResourceProjection({
    folders: await projectionFolders(workspaceId, false),
    notes: [],
    shares: grants.flatMap(grant => grant.scopeType === 'folder' && grant.scopeId
      ? [{ accessLevel: grant.role, resourceId: grant.scopeId, resourceType: 'folder' as const }]
      : []),
  })
}

function projectedFileFields(row: FileRow, projection: SharedResourceProjection | null) {
  if (!projection) return { parentFolderId: row.parentFolderId, path: row.path }
  if (!row.parentFolderId) {
    return { parentFolderId: null, path: row.name }
  }

  const parentSegments = projection.visibleFolderSegmentsById.get(row.parentFolderId) ?? []
  return {
    parentFolderId: projection.visibleFolderIds.has(row.parentFolderId) ? row.parentFolderId : null,
    path: [...parentSegments, row.name].join('/'),
  }
}

function fileDto(row: FileRow, projection: SharedResourceProjection | null, href: string) {
  const fields = projectedFileFields(row, projection)
  return {
    id: row.id,
    name: row.name,
    href: href === row.path ? fields.path : href,
    ...fields,
    kind: row.kind as FileAsset['kind'],
    mimeType: row.mimeType,
    size: row.size,
    state: row.state as FileAsset['state'],
  }
}

export async function fileDtoForUser(userId: string, row: FileRow, href = row.path, viewer?: Viewer) {
  return fileDto(row, await userProjection(userId, row, viewer), href)
}

export async function fileDtoForAgent(context: AgentContext, row: FileRow, href = row.path) {
  return fileDto(row, await agentProjection(context, row.workspaceId), href)
}

export async function fileMetadataForUser(userId: string, row: FileRow, viewer?: Viewer): Promise<FileMetadata> {
  const access = viewer ?? await requireFileAccess(userId, row, 'view')
  const metadata = await withFileMetadata(userId, row, row.deletedAt ? 'view' : access.accessLevel)
  const projection = await userProjection(userId, row, access)
  return { ...metadata, ...projectedFileFields(row, projection) }
}

export async function fileMetadataForAgent(context: AgentContext, row: FileRow): Promise<FileMetadata> {
  const { accessLevel } = await requireFileAccess(context.agent.ownerUserId, row, 'view')
  const metadata = await withFileMetadataForViewer(null, row, accessLevel)
  const projection = await agentProjection(context, row.workspaceId)
  return {
    ...metadata,
    ...projectedFileFields(row, projection),
    permissions: { ...metadata.permissions, canFavorite: false, canShare: false, canDelete: false },
  }
}
