import { posix } from 'node:path'
import { truncateEntryName } from '@/lib/workspace/names'

type Folder = { id: string; name: string; parentFolderId: string | null }

export function folderPathResolver(folders: Folder[], rootId?: string, join = posix.join) {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  const paths = new Map<string, string>()
  const visiting = new Set<string>()

  function resolve(id: string | null): string {
    if (!id || id === rootId) return ''
    const cached = paths.get(id)
    if (cached !== undefined) return cached
    const folder = byId.get(id)
    if (!folder) return ''
    if (visiting.has(id)) throw new Error('Circular folder hierarchy')
    visiting.add(id)
    const path = join(resolve(folder.parentFolderId), folder.name)
    visiting.delete(id)
    paths.set(id, path)
    return path
  }

  return resolve
}

// Workspace links use original names. Allocate the final archive paths once
// for all folders and entries before writing any links to the ZIP.
export function archivePaths(folders: Folder[], rootId?: string) {
  const used = new Set<string>()
  const folder = folderPathResolver(folders, rootId, allocate)

  function allocate(parent: string, name: string) {
    for (let i = 1; ; i++) {
      const path = posix.join(parent, safePathSegment(name, i))
      const key = path.toLowerCase()
      if (used.has(key)) continue
      used.add(key)
      return path
    }
  }

  return (parentId: string | null, name: string) => allocate(folder(parentId), name)
}

export function safePathSegment(value: string, index = 1) {
  const segment = value.normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const extension = posix.extname(segment)
  const suffix = Buffer.byteLength(extension) < 90 ? extension : ''
  const stem = segment.slice(0, segment.length - suffix.length)
  const counter = index === 1 ? '' : ' (' + index + ')'
  return truncateEntryName(stem, counter + suffix, 'Untitled')
}
