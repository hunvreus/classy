import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { isBlockedContext, isEscaped, markdownQuery } from './helpers'
import { blockRevision } from './incremental-markdown'

type Footnote = { marker: string; number: number; definition: number; body: number; end: number; uses: number[] }
type References = {
  links: Map<string, string>
  notes: Map<string, Footnote>
  // All reserved labels, including unresolved references and ambiguous definitions.
  labels: Set<string>
}
const cache = new WeakMap<Tree, References>()
// Link destinations have no offsets. Only footnotes need positions from
// the exact tree after an edit above their definitions.
const destinations = new WeakMap<object, References['links']>()

function key(label: string) {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

const referenceNodes = markdownQuery('HTMLBlock', 'LinkReference', 'FootnoteDefinition', 'FootnoteRef')

// Definitions may be below the viewport. Reuse the index while the parse tree is unchanged.
export function references(state: EditorState, tree = syntaxTree(state)) {
  const cached = cache.get(tree)
  if (cached) return cached
  const links = new Map<string, string>()
  const notes = new Map<string, Footnote>()
  const labels = new Set<string>()
  const uses = new Map<string, number[]>()
  referenceNodes(tree, n => {
    if (n.name === 'HTMLBlock') return false
    if (n.name === 'LinkReference') {
      const label = n.node.getChild('LinkLabel')
      const url = n.node.getChild('URL')
      if (!label || !url) return false
      const id = key(state.sliceDoc(label.from + 1, label.to - 1))
      if (!id.startsWith('^') && !links.has(id)) links.set(id, state.sliceDoc(url.from, url.to).replace(/^<|>$/g, ''))
      return false
    }
    if (n.name === 'FootnoteDefinition') {
      const mark = n.node.getChild('FootnoteMark')!
      const marker = state.sliceDoc(n.from, mark.to - 1)
      const id = key(marker.slice(2, -1))
      const body = mark.to + Number(state.sliceDoc(mark.to, mark.to + 1) === ' ')
      // Never guess which definition a citation refers to after a merge.
      if (labels.has(id)) notes.delete(id)
      else {
        labels.add(id)
        notes.set(id, { marker, number: 0, definition: n.from, body, end: n.to, uses: [] })
      }
    }
    if (n.name === 'FootnoteRef') {
      const id = key(state.sliceDoc(n.from + 2, n.to - 1))
      const refs = uses.get(id) ?? []
      refs.push(n.from)
      uses.set(id, refs)
    }
  })
  let number = 0
  for (const [id, positions] of uses) {
    labels.add(id)
    const note = notes.get(id)
    if (note) { note.uses = positions; note.number = ++number }
  }
  for (const note of notes.values()) if (!note.number) note.number = ++number
  const result = { links, notes, labels }
  cache.set(tree, result)
  destinations.set(blockRevision(tree), links)
  return result
}

// Ambiguous definitions stay literal, including their editable Markdown prefixes.
export function footnoteDefinition(state: EditorState, from: number, to: number) {
  const id = key(state.sliceDoc(from + 2, to - 2))
  const note = references(state).notes.get(id)
  return note?.definition === from ? { id, note } : undefined
}

export function referenceHref(state: EditorState, node: SyntaxNode) {
  const label = node.getChild('LinkLabel')
  const [start, end] = node.getChildren('LinkMark')
  if (!start || !end) return
  const id = label && label.to > label.from + 2
    ? state.sliceDoc(label.from + 1, label.to - 1)
    : state.sliceDoc(start.to, end.from)
  const links = destinations.get(blockRevision(syntaxTree(state))) ?? references(state).links
  return links.get(key(id))
}

export const literalLinks = new Set([
  'InlineMath', 'DisplayMath', 'FencedCode', 'CodeBlock', 'InlineCode', 'CodeText', 'Frontmatter', 'HTMLBlock', 'URL',
])
const hiddenInTables = new Set([...literalLinks, 'Table'])

// Editing suggestions can start at "[[". Rendering and navigation require a complete link.
export function* wikilinksIn(state: EditorState, from: number, to: number, render = false) {
  const blocked = render ? hiddenInTables : literalLinks
  for (const match of state.sliceDoc(from, to).matchAll(/!?\[\[([^\[\]\n]+)\]\]/g)) {
    const start = from + match.index
    const end = start + match[0].length
    const line = state.doc.lineAt(start)
    if (isEscaped(line.text, start - line.from) || isEscaped(match[1])) continue
    if (isBlockedContext(state, start + 1, blocked) || isBlockedContext(state, end - 1, blocked)) continue
    yield { start, end, source: match[0], label: match[1], embed: match[0].startsWith('!') }
  }
}

export function markdownLinkAt(state: EditorState, pos: number) {
  const inner = syntaxTree(state).resolveInner(pos, 1)
  let node = inner
  while (node.parent && node.name !== 'Link' && node.name !== 'Image') node = node.parent
  if (node.name !== 'Link' && node.name !== 'Image') {
    if (inner.name !== 'URL' && inner.name !== 'Autolink') return
    return { from: inner.from, to: inner.to, url: state.sliceDoc(inner.from, inner.to), image: false, alt: null, bare: true }
  }
  const direct = node.getChild('URL')
  const url = direct ? state.sliceDoc(direct.from, direct.to) : referenceHref(state, node)
  if (!url) return
  const image = node.name === 'Image'
  const [start, end] = node.getChildren('LinkMark')
  const alt = image && start && end ? state.sliceDoc(start.to, end.from) : null
  return { from: node.from, to: node.to, url, image, alt, bare: false }
}
