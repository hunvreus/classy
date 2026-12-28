import { eq } from 'drizzle-orm'
import { workspaces } from '@/db/app-schema'

// Handles cannot contain "~". A durable link can use the same signed-in
// route, which resolves access first and replaces the address with the handle.
export function workspaceAddress(id: string) {
  return '~' + id
}

export function workspaceAt(address: string) {
  return address.startsWith('~')
    ? eq(workspaces.id, address.slice(1))
    : eq(workspaces.handle, address)
}

export function stableWorkspacePath(workspaceId: string, path: string) {
  return path.replace(/^\/[^/]+/, '/' + encodeURIComponent(workspaceAddress(workspaceId)))
}
