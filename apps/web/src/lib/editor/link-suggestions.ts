import { ArrowLeft, FileText, Hash, Link, Search, type IconComponent } from '@/components/icons'
import { entryIcon } from '@/lib/workspace/file-icons'
import { isExternalTarget, type HeadingChoice, type HeadingSource } from './heading-search'
import {
  headingDestination, headingQuery, linkDestination, resolvePickerTarget,
  type LinkFormatOptions, type WikilinkTarget,
} from './link-format'

export type LinkSuggestion = {
  id: string
  label: string
  description?: string
  icon: IconComponent
  footer?: boolean
} & (
  | { kind: 'entry'; target: WikilinkTarget; exact: boolean }
  | { kind: 'outline'; target: WikilinkTarget; exact: boolean }
  | { kind: 'url' }
  | { kind: 'heading'; choice: HeadingChoice }
  | { kind: 'browse' }
  | { kind: 'back' }
  | { kind: 'scope'; query: '#' | '##' }
)

const browse: LinkSuggestion = { kind: 'browse', id: 'browse', label: 'Link to heading…', icon: Hash, footer: true }
const back: LinkSuggestion = { kind: 'back', id: 'back', label: 'Back to links', icon: ArrowLeft, footer: true }
const scopes: LinkSuggestion[] = [
  { kind: 'scope', id: 'current', label: 'This note', icon: FileText, query: '#' },
  { kind: 'scope', id: 'workspace', label: 'Search workspace', icon: Search, query: '##' },
]

export function headingSuggestion(choice: HeadingChoice): LinkSuggestion {
  return {
    kind: 'heading', choice, icon: Hash, label: choice.label, description: choice.description,
    id: `heading:${choice.target?.id ?? ''}#${choice.heading.slug}`,
  }
}

export function isNoteQuery(input: string) {
  return !input.includes('#') && !isExternalTarget(input)
}

// A failed note search must never implicitly choose a scope and overwrite the query.
export function canHighlightFirst(items: LinkSuggestion[], input: string) {
  return !input.trim() || items[0]?.kind !== 'scope'
}

export function linkSuggestions(targets: WikilinkTarget[], input: string, {
  limit, source, folder, browsing, urls = [],
}: { limit: number; source?: HeadingSource; folder?: string; browsing: boolean; urls?: string[] }): LinkSuggestion[] {
  const term = input.trim().toLowerCase()
  // Resolve the written destination before ranking partial matches by recency.
  // This includes relative paths, encoded Markdown paths and same-name notes.
  const exact = term && isNoteQuery(term) ? resolvePickerTarget(targets, input, folder) : undefined
  const matches = []
  for (const target of targets) {
    if (browsing && (target.kind !== 'note' || target.id === source?.noteId)) continue
    const score = target === exact ? 110 : targetScore(target, term)
    if (!score && term) continue
    matches.push({ target, score, updated: timestamp(target.updatedAt) })
  }
  matches.sort((a, b) => b.score - a.score || b.updated - a.updated ||
    a.target.label.localeCompare(b.target.label) || a.target.id.localeCompare(b.target.id))
  const entries = matches.slice(0, limit)
    .map(({ target }): LinkSuggestion => ({
      kind: browsing ? 'outline' : 'entry', id: 'entry:' + target.id, target, exact: target === exact,
      label: target.label, description: target.description,
      icon: entryIcon({ contentType: target.contentType, name: target.label, kind: target.kind }),
    }))

  if (browsing) {
    const showScopesFirst = !term || (exact && exact.id === source?.noteId)
    return showScopesFirst ? [...scopes, ...entries, back] : [...entries, ...scopes, back]
  }

  for (const label of urls) {
    if (entries.length >= limit) break
    if (label.toLowerCase().includes(term)) entries.push({ kind: 'url', id: label, label, icon: Link })
  }
  // Keep the command reachable even when ordinary results fill the list.
  if (source && (!term || matches.some(({ target }) => target.kind === 'note'))) entries.push(browse)
  return entries
}

export function headingShortcut(item: LinkSuggestion | undefined, input: string, targets: WikilinkTarget[], format: LinkFormatOptions) {
  // Leave a literal # to the editor for an exact path or a leading # / ##.
  if (!input.trim() || (item?.kind !== 'entry' && item?.kind !== 'outline') || item.exact || item.target.kind !== 'note') return
  return headingQuery(item.target, targets, format)
}

export function linkAction(item: LinkSuggestion, targets: WikilinkTarget[], format: LinkFormatOptions) {
  switch (item.kind) {
    case 'browse':
    case 'back':
      return { kind: 'browse', browsing: item.kind === 'browse' } as const
    case 'scope':
      return { kind: 'query', query: item.query } as const
    case 'outline':
      return { kind: 'query', query: headingQuery(item.target, targets, format) } as const
    default:
      return item
  }
}

export function suggestionDestination(item: Extract<LinkSuggestion, { kind: 'entry' | 'heading' }>, targets: WikilinkTarget[], format: LinkFormatOptions) {
  return item.kind === 'heading' ? headingDestination(item.choice, targets, format) : linkDestination(item.target, targets, format)
}

function targetScore(target: WikilinkTarget, query: string) {
  if (!query) return 0

  const label = target.label.toLowerCase()
  const path = target.path.toLowerCase()
  if (label === query) return 100
  if (label.startsWith(query)) return 75
  if (path.startsWith(query)) return 60
  if (label.includes(query)) return 50
  if (path.includes(query)) return 25
  return 0
}

function timestamp(value: string | null | undefined) {
  return value ? Date.parse(value) || 0 : 0
}
