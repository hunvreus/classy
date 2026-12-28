import { decodeLinkPath, headingLimit } from '@classy/contracts/link-target'
import type { Text } from '@codemirror/state'
import { loadHeadings, searchWorkspaceHeadings } from '@/lib/workspace/search-api'
import { documentHeadings, type Heading } from './headings'
import { resolvePickerTarget, type WikilinkTarget } from './link-format'

export type HeadingChoice = {
  label: string
  description: string
  heading: Heading
  target?: WikilinkTarget
}

export type HeadingSearch = {
  items: HeadingChoice[]
  load?: (signal: AbortSignal) => Promise<HeadingChoice[]>
}

export type HeadingSource = {
  noteId: string
  cached: (note: WikilinkTarget) => Heading[] | undefined
  read: (note: WikilinkTarget, signal: AbortSignal) => Promise<Heading[]>
  search: (term: string, signal: AbortSignal) => Promise<{ id: string; heading: Heading }[]>
}

export function isExternalTarget(query: string) {
  return /^(?:[a-z][\w+.-]*:|\/\/)/i.test(query.trimStart())
}

export function isHeadingTarget(query: string) {
  return query.includes('#') && !isExternalTarget(query)
}

// Cache complete outlines only for notes opened with Note#. Workspace results
// are partial and must never replace a note's outline or the live document.
export function workspaceHeadings(workspaceId: string, noteId: string): HeadingSource {
  const cache = new Map<string, { updatedAt?: string | null; headings: Heading[] }>()
  return {
    noteId,
    cached(note) {
      const entry = cache.get(note.id)
      if (entry && entry.updatedAt === note.updatedAt) return entry.headings
    },
    async read(note, signal) {
      const { items } = await loadHeadings(workspaceId, note.id, signal)
      signal.throwIfAborted()
      const headings = items[0]?.headings ?? []
      cache.set(note.id, { updatedAt: note.updatedAt, headings })
      return headings
    },
    async search(term, signal) {
      return (await searchWorkspaceHeadings(workspaceId, term, noteId, signal)).items
    },
  }
}

const outlines = new WeakMap<Text, Heading[]>()

function liveHeadings(doc: Text) {
  let headings = outlines.get(doc)
  if (!headings) {
    headings = documentHeadings(doc.toString())
    outlines.set(doc, headings)
  }
  return headings
}

function choice(heading: Heading, target?: WikilinkTarget): HeadingChoice {
  const page = target ? [target.path, target.label].filter(Boolean).join('/') : 'This note'
  return { heading, target, label: heading.text, description: page + ' · Line ' + heading.line }
}

function rank({ text, slug }: Heading, term: string) {
  const label = text.toLowerCase()
  if (label === term || slug === term) return 0
  if (label.startsWith(term) || slug.startsWith(term)) return 1
  if (label.includes(term) || slug.includes(term)) return 2
  return -1
}

function matches(headings: Heading[], term: string, target?: WikilinkTarget) {
  const groups: HeadingChoice[][] = [[], [], []]
  for (const heading of headings) {
    const group = groups[rank(heading, term)]
    if (group && group.length < headingLimit) group.push(choice(heading, target))
  }
  return groups.flat().slice(0, headingLimit)
}

export function searchHeadings(
  input: string, doc: Text, targets: WikilinkTarget[], folder?: string, source?: HeadingSource,
): HeadingSearch | undefined {
  const query = input.trimStart()
  if (!isHeadingTarget(query)) return
  const hash = query.indexOf('#')
  const all = query.startsWith('##')
  const term = decodeLinkPath(query.slice(all ? 2 : hash + 1)).trim().toLowerCase()
  const selected = hash ? resolvePickerTarget(targets, query.slice(0, hash), folder) : undefined
  if (hash && selected?.kind !== 'note') return
  if (selected && selected.id !== source?.noteId) {
    if (!source) return { items: [] }
    const headings = source.cached(selected)
    if (headings) return { items: matches(headings, term, selected) }
    return { items: [], load: async signal => matches(await source.read(selected, signal), term, selected) }
  }
  const items = matches(liveHeadings(doc), term, selected)
  if (!all || !source) return { items }
  return {
    items,
    async load(signal) {
      const remote = await source.search(term, signal)
      const notes = new Map(targets.filter(t => t.kind === 'note' && t.id !== source.noteId).map(t => [t.id, t]))
      const results = remote.flatMap(({ id, heading }) => {
        const target = notes.get(id)
        return target ? [choice(heading, target)] : []
      })
      // Alternate ties so a long outline cannot hide the rest of the workspace.
      const combined = []
      for (let i = 0; i < Math.max(items.length, results.length); i++) {
        if (items[i]) combined.push(items[i])
        if (results[i]) combined.push(results[i])
      }
      return combined.sort((a, b) => rank(a.heading, term) - rank(b.heading, term)).slice(0, headingLimit)
    },
  }
}

export function requestHeadings(search: HeadingSearch, done: (items: HeadingChoice[], error?: string) => void) {
  const load = search.load
  if (!load) return
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(() => {
    load(signal).then(items => {
      if (!signal.aborted) done(items)
    }, () => {
      if (!signal.aborted) done(search.items, 'Couldn’t load headings')
    })
  }, 100)
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}
