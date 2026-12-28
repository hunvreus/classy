import { fetchJson } from '@/lib/http'

export type AdminUser = {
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

export type AdminWorkspace = {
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

export type AdminAuditEvent = {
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

export async function listAdminUsers(query: string) {
  return fetchJson<{ users: Array<AdminUser> }>(adminUrl('/api/admin/users', query))
}

export async function listAdminWorkspaces(query: string) {
  return fetchJson<{ workspaces: Array<AdminWorkspace> }>(adminUrl('/api/admin/workspaces', query))
}

export async function listAdminAuditEvents(query: string) {
  return fetchJson<{ events: Array<AdminAuditEvent> }>(adminUrl('/api/admin/audit-events', query))
}

export async function setAdminUserSuspended(
  userId: string,
  input: { reason?: string | null; suspendDefaultWorkspace?: boolean; suspended: boolean },
) {
  return fetchJson<void>(`/api/admin/users/${encodeURIComponent(userId)}/suspension`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

export async function setAdminWorkspaceSuspended(workspaceId: string, input: { reason?: string | null; suspended: boolean }) {
  return fetchJson<void>(`/api/admin/workspaces/${encodeURIComponent(workspaceId)}/suspension`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

function adminUrl(path: string, query: string) {
  const params = new URLSearchParams()
  if (query.trim()) {
    params.set('q', query.trim())
  }

  const search = params.toString()
  return search ? `${path}?${search}` : path
}
