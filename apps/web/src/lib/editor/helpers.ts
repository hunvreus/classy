import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { Facet, type ChangeSet, type EditorState, type Line, type Text } from '@codemirror/state'
import { IterMode, type SyntaxNodeRef, type Tree } from '@lezer/common'
import { lineEnd } from './line-endings'

// Only the first block can be YAML. Searching all siblings on a miss makes
// parsing a note without Properties linear in the number of blocks.
export function frontmatterNode(tree: Tree) {
  const first = tree.topNode.firstChild
  return first?.name === 'Frontmatter' ? first : null
}

export type Edit = { from: number; to: number; inserted: number }

export function singleEdit(changes: ChangeSet): Edit | null {
  let edit: Edit | null = null
  let count = 0
  changes.iterChangedRanges((from, to, a, b) => {
    if (++count === 1) edit = { from, to, inserted: b - a }
  })
  return count === 1 ? edit : null
}

export const visualMode = Facet.define<boolean, boolean>({ combine: values => values.includes(true) })

export function canEdit(state: EditorState) {
  return !state.readOnly && state.facet(EditorView.editable)
}

export function occupiesWholeLines(doc: Text, from: number, to: number) {
  const first = doc.lineAt(from)
  const last = doc.lineAt(to)
  return !first.text.slice(0, from - first.from).trim() && !last.text.slice(to - last.from).trim()
}

export function fenceMark(state: EditorState, line: Line) {
  const offset = line.text.search(/`{3,}|~{3,}/)
  if (offset < 0) return null
  const mark = syntaxTree(state).resolve(line.from + offset, 1)
  return mark.name === 'CodeMark' && mark.parent?.name === 'FencedCode' ? mark : null
}

// Visual navigation skips code fences but preserves editable blank lines.
export function adjacentLine(state: EditorState, from: Line, forward: boolean, skipFences = true) {
  const step = forward ? 1 : -1
  for (let n = from.number + step; n >= 1 && n <= state.doc.lines; n += step) {
    const line = state.doc.line(n)
    if (!skipFences || !fenceMark(state, line)) return line
  }
}

// A divider or standalone equation has no editable text on its rendered line.
// Select it as a unit from either side, including the last line of a math block.
export function blockRange(state: EditorState, line: Line) {
  const offset = line.text.search(/\S/)
  if (offset < 0) return
  const node = syntaxTree(state).resolve(line.from + offset, 1)
  if (node.name === 'HorizontalRule') return { anchor: node.from, head: lineEnd(line) }
  if (node.name === 'DisplayMath' && occupiesWholeLines(state.doc, node.from, node.to))
    return { anchor: node.from, head: node.to }
}

// An odd number of preceding backslashes escapes the next delimiter.
export function isEscaped(text: string, at = text.length) {
  let start = at
  while (start > 0 && text[start - 1] === '\\') start--
  return (at - start) % 2 === 1
}

const defaultBlockedNodes = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText'])

export function isBlockedContext(
  state: EditorState,
  pos: number,
  blockedNodes: ReadonlySet<string> = defaultBlockedNodes,
  side: -1 | 0 = -1,
) {
  let node = syntaxTree(state).resolveInner(pos, side)
  while (node) {
    if (blockedNodes.has(node.name)) return true
    if (!node.parent) break
    node = node.parent
  }
  return false
}

export function modulo(value: number, length: number) {
  return ((value % length) + length) % length
}

const verbatim = new Set(['Frontmatter', 'CodeBlock', 'FencedCode', 'InlineCode'])

// Global layout and reference passes need matches outside the viewport. Lezer
// shares unchanged subtrees between edits, including its anonymous groups.
// Cache only the absence of syntax, never absolute positions or rendered output.
export function markdownQuery(...names: string[]) {
  const wanted = new Set(names)
  const empty = new WeakSet<Tree>()
  return (tree: Tree, visit?: (node: SyntaxNodeRef) => boolean | void) => {
    let lastMatch = -1
    tree.iterate({
      mode: IterMode.IncludeAnonymous,
      enter(node) {
        if ((node.tree && empty.has(node.tree)) || verbatim.has(node.name)) return false
        if (!wanted.has(node.name)) return
        lastMatch = node.from
        return visit?.(node)
      },
      leave({ tree, from }) {
        if (tree && lastMatch < from) empty.add(tree)
      },
    })
    return lastMatch >= 0
  }
}
