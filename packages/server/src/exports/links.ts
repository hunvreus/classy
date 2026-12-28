import { posix } from 'node:path'
import { encodeMarkdownHref } from '@classy/contracts/link-target'
import { parseRefs } from '@/server/refs/parse'
import { createWorkspaceResolveGraph, resolveWorkspaceHref } from '@/server/workspace/resolve'

type File = { id: string; path: string; workspacePath: string }
type Note = { path: string; workspaceFolderPath: string }

export function archiveLinks(files: File[]) {
  const graph = createWorkspaceResolveGraph({
    files: files.map(file => ({ id: file.id, path: file.workspacePath })),
    folders: [],
    notes: [],
  })
  const byId = new Map(files.map(file => [file.id, file]))
  const referenced = new Set<string>()

  function rewrite(note: Note, content: string) {
    if (!byId.size) return content
    for (const ref of parseRefs(content).reverse()) {
      const resolved = resolveWorkspaceHref(note.workspaceFolderPath, ref.rawHref, graph)
      const file = resolved.targetId && byId.get(resolved.targetId)
      if (!file) continue
      referenced.add(file.id)
      const href = posix.relative(posix.dirname(note.path), file.path) || posix.basename(file.path)
      if (ref.wiki) {
        const { from, to, alias, fragment } = ref.wiki
        const label = alias || posix.basename(file.workspacePath)
        const link = markdownFileLink(ref.kind === 'embed', label, href, fragment)
        content = content.slice(0, from) + link + content.slice(to)
      } else {
        content = content.slice(0, ref.anchorStart) + encodeMarkdownHref(href) + content.slice(ref.anchorEnd)
      }
    }
    return content
  }

  return { rewrite, referenced }
}

function markdownFileLink(embed: boolean, label: string, href: string, fragment: string) {
  const safeLabel = label.replace(/([\\[\]])/g, '\\$1')
  const safeHref = encodeMarkdownHref(href) + (fragment ? '#' + encodeURIComponent(fragment.slice(1)) : '')
  return embed ? `![${safeLabel}](${safeHref})` : `[${safeLabel}](${safeHref})`
}
