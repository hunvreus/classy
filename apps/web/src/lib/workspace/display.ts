import type { Folder } from '@/lib/workspace/types'
import type { WorkspaceInviteRole, WorkspaceRole } from '@/lib/workspace/settings-api'

export function getWorkspaceFallback(name: string) {
  const trimmed = name.trim()
  if (!trimmed) {
    return 'W'
  }

  const parts = trimmed.split(/\s+/).filter(Boolean)
  return (parts[0]?.[0] ?? 'W').toUpperCase()
}

type UserFallbackInput = {
  id?: string | null
  email?: string | null
  handle?: string | null
  name?: string | null
}

/**
 * Returns the visible label for a user-like record.
 * Falls back from display name to handle, email, then id/fallback.
 */
export function getUserLabel(user: UserFallbackInput, fallback = user.id ?? 'Someone') {
  for (const value of [user.name, user.handle, user.email, fallback]) {
    const trimmed = value?.trim()
    if (trimmed) {
      return trimmed
    }
  }

  return 'Someone'
}

export function getUserFallback(user: UserFallbackInput) {
  const value = (user.name || user.handle || user.email || '?').replace(/^@+/, '').trim()
  return value ? value.slice(0, 1).toLocaleUpperCase() : '?'
}

export function buildFolderPath(parentFolderId: string | null, folders: Folder[]) {
  return parentFolderId ? folderPathLookup(folders)(parentFolderId) : ''
}

export function folderPathLookup(folders: Folder[]) {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  const paths = new Map<string, string>()

  return (id: string | null) => {
    if (!id) return ''
    const cached = paths.get(id)
    if (cached !== undefined) return cached

    // A partial tree may omit ancestors. A malformed import may contain a cycle.
    const seen = new Set<string>()
    const segments = []
    let folder = byId.get(id)
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id)
      segments.push(folder.name)
      folder = folder.parentFolderId ? byId.get(folder.parentFolderId) : undefined
    }
    const path = segments.reverse().join('/')
    paths.set(id, path)
    return path
  }
}

export function nameFromPath(path: string) {
  const trimmed = path.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
  return trimmed.split('/').filter(Boolean).at(-1) ?? path
}

export function parentPathFromPath(path: string) {
  const trimmed = path.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
  const segments = trimmed.split('/').filter(Boolean)
  return segments.length > 1 ? segments.slice(0, -1).join('/') : ''
}

export function roleLabel(role: WorkspaceRole | WorkspaceInviteRole) {
  if (role === 'owner') {
    return 'Owner'
  }
  if (role === 'admin') {
    return 'Admin'
  }
  return 'Member'
}
