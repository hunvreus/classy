import type { Folder } from '@/lib/workspace/types'

export function formatUpdated(updatedAt: string, now: number) {
  const time = Date.parse(updatedAt)

  if (Number.isNaN(time)) {
    return null
  }

  const seconds = Math.max(0, Math.floor((now - time) / 1000))

  if (seconds < 60) {
    return 'just now'
  }

  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ago`
  }

  if (seconds < 86_400) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return minutes > 0 ? `${hours}h ${minutes}m ago` : `${hours}h ago`
  }

  return `${Math.floor(seconds / 86_400)}d ago`
}

export function collectFolderIds(folders: Folder[], rootId: string) {
  const children = new Map<string, string[]>()
  for (const { id, parentFolderId } of folders) {
    if (!parentFolderId) continue
    const siblings = children.get(parentFolderId)
    if (siblings) siblings.push(id)
    else children.set(parentFolderId, [id])
  }

  const ids = new Set([rootId])
  // Set iteration also visits new additions, exactly once even for malformed trees.
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return ids
}
