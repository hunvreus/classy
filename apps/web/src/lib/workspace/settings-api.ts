import { fetchJson } from '@/lib/http'
import type { WorkspaceSummary } from '@/lib/workspace/types'
import type { WorkspaceConfig } from '@classy/contracts/workspace-config'
export type { FileBase, LinkPath, LinkSyntax, WorkspaceConfig } from '@classy/contracts/workspace-config'

export type WorkspaceRole = 'owner' | 'admin' | 'member'
export type WorkspaceInviteRole = Exclude<WorkspaceRole, 'owner'>

export type WorkspaceSettings = {
  role: WorkspaceRole
  workspace: {
    id: string
    createdByUserId: string
    handle: string
    name: string
    image: string | null
    config: WorkspaceConfig
    default: boolean
    createdAt: string
    updatedAt: string
  }
  members: Array<{
    id: string
    name: string
    email: string
    handle: string | null
    image: string | null
    role: WorkspaceRole
    status: 'active'
    createdAt: string
    updatedAt: string
  }>
  invites: Array<{
    id: string
    email: string
    role: WorkspaceInviteRole
    status: 'pending'
    invitedByUserId: string
    expiresAt: string | null
    createdAt: string
    updatedAt: string
  }>
}

export function listWorkspaces() {
  return fetchJson<{ workspaces: Array<WorkspaceSummary> }>('/api/workspaces')
}

export function createWorkspace(name: string, handle?: string) {
  return fetchJson<WorkspaceSummary>('/api/workspaces', {
    body: JSON.stringify({ handle, name }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}

export function leaveWorkspace(workspaceId: string) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/leave`, {
    method: 'POST',
  })
}

export function loadWorkspaceSettings(workspaceId: string) {
  return fetchJson<WorkspaceSettings>(`/api/workspaces/${workspaceId}/settings`)
}

export function updateWorkspaceSettings(
  workspaceId: string,
  input: {
    config?: WorkspaceConfig
    name?: string
    handle?: string | null
    image?: string | null
  },
  account?: string,
) {
  return fetchJson<WorkspaceSettings>(`/api/workspaces/${workspaceId}/settings`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', ...(account && { 'X-Classy-Account': account }) },
    method: 'PATCH',
  })
}

export function inviteWorkspaceMember(
  workspaceId: string,
  input: { email: string; role: WorkspaceInviteRole },
) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/invites`, {
    body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}

export function revokeWorkspaceInvite(workspaceId: string, inviteId: string) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/invites/${inviteId}/revoke`, {
    method: 'POST',
  })
}

export function removeWorkspaceMember(workspaceId: string, memberId: string, revokeDelegated: boolean) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/members/${memberId}/remove?revokeDelegated=${revokeDelegated}`, {
    method: 'POST',
  })
}

export function deleteWorkspace(workspaceId: string) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}`, {
    method: 'DELETE',
  })
}

export function updateWorkspaceMemberRole(
  workspaceId: string,
  memberId: string,
  role: Exclude<WorkspaceRole, 'owner'>,
) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/members/${memberId}/role`, {
    body: JSON.stringify({ role }),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

export function updateWorkspaceInviteRole(workspaceId: string, inviteId: string, role: WorkspaceInviteRole) {
  return fetchJson<{ ok: true }>(`/api/workspaces/${workspaceId}/invites/${inviteId}/role`, {
    body: JSON.stringify({ role }),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

export async function uploadWorkspaceAvatar(workspaceId: string, file: File) {
  const formData = new FormData()
  formData.set('file', file)

  const response = await fetch(`/api/workspaces/${workspaceId}/avatar`, {
    body: formData,
    method: 'POST',
  })

  if (!response.ok) {
    const error = await response.json().catch(() => null) as { error?: unknown } | null
    throw new Error(typeof error?.error === 'string' ? error.error : `Request failed: ${response.status}`)
  }

  const payload = (await response.json()) as { url: string }
  return payload.url
}

export type WorkspaceConnection = {
  clientId: string | null
  ownerId: string
  id: string
  name: string
  owner: string
  type: string
  access: string
  lastUsedAt: string | null
  blocked: boolean
}

export function workspaceConnections(id: string) {
  return fetchJson<{ connections: WorkspaceConnection[] }>(`/api/workspaces/${id}/connections`)
}

export function blockWorkspaceConnection(workspace: string, change: { id: string; blocked: boolean }) {
  return fetchJson<{ ok: boolean }>(`/api/workspaces/${workspace}/connections`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  })
}
