import { fetchJson } from '@/lib/http'

export type ShareAccessLevel = 'view' | 'comment' | 'edit' | 'full_access'
export type PublicShareAccessLevel = 'off' | Exclude<ShareAccessLevel, 'full_access'>
export type ShareResourceType = 'note' | 'folder'

export type ResourceSharesView = {
  resourceType: ShareResourceType
  resourceId: string
  url: string
  workspaceId: string
  workspace: {
    id: string
    name: string
    image: string | null
  }
  publicAccess: PublicShareAccessLevel
  shares: Array<{
    id: string
    granteeId: string
    accessLevel: ShareAccessLevel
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
    accessLevel: ShareAccessLevel
    invitedByUserId: string
    createdAt: string
    updatedAt: string
  }>
}

export function listResourceShares(workspaceId: string, resourceType: ShareResourceType, resourceId: string) {
  return fetchJson<ResourceSharesView>(sharePath(workspaceId, resourceType, resourceId))
}

export function upsertUserShare(
  workspaceId: string,
  resourceType: ShareResourceType,
  resourceId: string,
  input:
    | { email: string; accessLevel: ShareAccessLevel }
    | { granteeId: string; accessLevel: ShareAccessLevel }
    | { inviteId: string; accessLevel: ShareAccessLevel },
) {
  return fetchJson<ResourceSharesView>(sharePath(workspaceId, resourceType, resourceId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function deleteUserShare(
  workspaceId: string,
  resourceType: ShareResourceType,
  resourceId: string,
  input: { granteeId?: string; inviteId?: string },
) {
  return fetchJson<{ ok: true }>(sharePath(workspaceId, resourceType, resourceId), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function setPublicShare(
  workspaceId: string,
  resourceType: ShareResourceType,
  resourceId: string,
  accessLevel: PublicShareAccessLevel,
) {
  return fetchJson<{ ok: true }>(sharePath(workspaceId, resourceType, resourceId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessLevel }),
  })
}

function sharePath(workspaceId: string, resourceType: ShareResourceType, resourceId: string) {
  const collection = resourceType === 'note' ? 'notes' : 'folders'
  return `/api/workspaces/${workspaceId}/${collection}/${resourceId}/shares`
}
