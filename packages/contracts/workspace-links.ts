import { decodeLinkPath } from './link-target.ts'
import type { LinkPath } from './workspace-config.ts'

type Entry = { type: 'file' | 'note'; path: string }
export type WorkspaceLinks<T extends Entry = Entry> = {
  byPath: Map<string, T>
  byAlias: Map<string, T[]>
}

export function noteShortestAliases(name: string) {
  return [name, name + '.md']
}

function basename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

// File paths take priority over note aliases. Existing ambiguous bare links
// resolve deterministically, but new links must uniquely identify their target.
export function indexWorkspaceLinks<T extends Entry>(entries: Iterable<T>): WorkspaceLinks<T> {
  const byPath = new Map<string, T>()
  const byAlias = new Map<string, T[]>()
  for (const entry of entries) {
    const paths = entry.type === 'file' ? [entry.path] : noteShortestAliases(entry.path)
    for (const path of paths) {
      const key = path.toLowerCase()
      if (entry.type === 'file' || !byPath.has(key)) byPath.set(key, entry)
      const alias = basename(key)
      const matches = byAlias.get(alias)
      if (matches) matches.push(entry)
      else byAlias.set(alias, [entry])
    }
  }
  for (const matches of byAlias.values()) {
    if (matches.length > 1) matches.sort((a, b) => a.path.localeCompare(b.path, 'en'))
  }
  return { byPath, byAlias }
}

export function isBareWorkspaceHref(href: string) {
  return href.length > 0 && !href.startsWith('.') && !href.includes('/')
}

function resolvePath(folder: string, path: string) {
  const parts = folder.split('/').filter(Boolean)
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return null
    } else {
      parts.push(part)
    }
  }
  return parts.join('/') || null
}

// Read relative paths before workspace-root paths, independently of the
// setting used to format newly inserted links.
export function workspaceHrefCandidates(folder: string, href: string) {
  const path = decodeLinkPath(href)
  const first = resolvePath(path.startsWith('/') ? '' : folder, path)
  if (!first) return []
  if (!folder || path.startsWith('.') || path.startsWith('/')) return [first]
  const root = resolvePath('', path)
  return root && root !== first ? [first, root] : [first]
}

export function isExternalHref(href: string) {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')
}

export function resolveWorkspaceLink<T extends Entry>(links: WorkspaceLinks<T>, folder: string, href: string) {
  if (isExternalHref(href)) {
    return { targetType: 'external' as const, target: null, resolvedPath: null }
  }
  const paths = workspaceHrefCandidates(folder, href)
  for (const path of paths) {
    const target = links.byPath.get(path.toLowerCase())
    if (target) {
      return { targetType: target.type, target, resolvedPath: target.type === 'file' ? path : target.path }
    }
  }
  const alias = decodeLinkPath(href)
  const target = isBareWorkspaceHref(alias) && links.byAlias.get(alias.toLowerCase())?.[0]
  if (target) return { targetType: target.type, target, resolvedPath: target.path }
  return { targetType: 'unresolved' as const, target: null, resolvedPath: paths[0] ?? null }
}

export function workspaceLinkPath(links: WorkspaceLinks, folder: string, path: string, mode: LinkPath) {
  if (mode === 'relative') {
    const from = folder.split('/').filter(Boolean)
    const to = path.split('/').filter(Boolean)
    let shared = 0
    while (shared < to.length - 1 && from[shared] === to[shared]) shared++
    return '../'.repeat(from.length - shared) + to.slice(shared).join('/')
  }
  if (mode === 'shortest') {
    const name = basename(path)
    const matches = links.byAlias.get(name.toLowerCase())
    if (isBareWorkspaceHref(name) && matches?.length === 1 && matches[0].path === path) return name
  }
  const shadowed = folder && links.byPath.has((folder + '/' + path).toLowerCase())
  return shadowed || path.startsWith('.') ? '/' + path : path
}
