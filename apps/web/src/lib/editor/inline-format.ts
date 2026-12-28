import { splitWikilink } from '@classy/contracts/link-target'
import { referenceHref } from './references'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { MarkdownEdit } from './markdown-format'

export const markers = { bold: '**', italic: '*', code: '`', strike: '~~' }
export type MarkdownInlineFormat = keyof typeof markers
type Kind = MarkdownInlineFormat | 'link'
type Node = ReturnType<typeof syntaxTree>['topNode']
type Range = { from: number; to: number }
export type InlineSpan = Range & { kind: Kind; start: number; end: number }
type Run = Range & { space: string; marks: Map<Kind, InlineSpan>; selected: boolean }
const kinds = new Map<string, Kind>([
  ['Emphasis', 'italic'], ['StrongEmphasis', 'bold'], ['InlineCode', 'code'],
  ['Strikethrough', 'strike'], ['Link', 'link'],
])

// Use the same visible boundaries for decorations, commands and caret motion.
export function inlineMark(state: EditorState, node: Node): InlineSpan | null {
  const kind = kinds.get(node.name)
  if (!kind) return null
  let { from, to } = node
  const first = node.firstChild
  const last = kind === 'link' ? node.getChildren('LinkMark')[1] : node.lastChild
  if (!first || !last || first.to >= last.from) return null
  let start = first.to
  let end = last.from
  if (kind === 'link' && !node.getChild('URL') && !referenceHref(state, node)) {
    // Lezer sees the inner brackets of a wikilink as a shortcut reference.
    if (!from || state.sliceDoc(from - 1, from) !== '[' || state.sliceDoc(to, to + 1) !== ']') return null
    from--
    to++
    const { alias } = splitWikilink(state.sliceDoc(start, end))
    if (alias != null) start = end - alias.length
  }
  if (kind === 'code' && /^ [\s\S]*\S[\s\S]* $/.test(state.sliceDoc(start, end))) {
    start++
    end--
  }
  return { kind, from, to, start, end }
}

function outerEdge(state: EditorState, tree: ReturnType<typeof syntaxTree>, pos: number, side: -1 | 1) {
  let node = tree.resolveInner(pos, side)
  let edge = pos
  while (node.parent) {
    const mark = inlineMark(state, node)
    if (mark) edge = side < 0 ? mark.from : mark.to
    node = node.parent
  }
  return edge
}

// Include touching spans too: independently wrapping the second half of
// **one**two would leave four literal asterisks between the words.
function readRuns(state: EditorState, tree: ReturnType<typeof syntaxTree>, { from, to }: Range) {
  let start = from
  let end = to
  for (;;) {
    const left = outerEdge(state, tree, start, -1)
    const right = outerEdge(state, tree, end, 1)
    if (left === start && right === end) break
    start = left
    end = right
  }
  const runs: Run[] = []
  const stack: InlineSpan[] = []
  let cursor = start
  let space = ''
  function textUntil(stop: number) {
    while (cursor < stop) {
      const next = Math.min(stop, cursor < from ? from : cursor < to ? to : stop)
      const text = state.sliceDoc(cursor, next)
      const left = text.length - text.trimStart().length
      const right = text.trimEnd().length
      space += text.slice(0, left)
      if (left < right) {
        runs.push({
          from: cursor + left, to: cursor + right, space,
          marks: new Map(stack.map(mark => [mark.kind, mark])),
          selected: cursor >= from && next <= to,
        })
        space = text.slice(right)
      }
      cursor = next
    }
  }
  tree.iterate({
    from: start, to: end,
    enter(ref) {
      if (ref.to <= start || ref.from >= end) return false
      if (!kinds.has(ref.name)) return
      const mark = inlineMark(state, ref.node)
      if (!mark || mark.start < cursor) return
      if (mark.from < start) start = mark.from
      if (mark.to > end) end = mark.to
      textUntil(mark.from)
      stack.push(mark)
      cursor = mark.start
    },
    leave(ref) {
      const mark = stack.at(-1)
      if (!mark || mark.kind !== kinds.get(ref.name) || (mark.from !== ref.from && mark.from + 1 !== ref.from)) return
      textUntil(mark.end)
      cursor = mark.to
      stack.pop()
    },
  })
  textUntil(end)
  return { runs, start, end, space }
}

// Format the inline content of each Markdown block independently. Structural
// tokens and non-text blocks never enter the delimiter writer.
function selectedBlocks(state: EditorState, range: Range) {
  const blocks: Array<ReturnType<typeof readRuns>> = []
  if (range.from === range.to) return blocks
  const tree = ensureSyntaxTree(state, state.doc.lineAt(range.to).to, 50) ?? syntaxTree(state)
  tree.iterate({
    ...range,
    enter(ref) {
      if (ref.name === 'Frontmatter' || ref.name === 'FencedCode' || ref.name === 'CodeBlock') return false
      if (!/^(Paragraph|ATXHeading[1-6]|SetextHeading[12]|Task|TableCell)$/.test(ref.name)) return
      let from = Math.max(ref.from, range.from)
      const end = Math.min(ref.to, range.to)
      function add(until: number) {
        const to = Math.min(end, until)
        if (from >= to) return
        const block = readRuns(state, tree, { from, to })
        if (block.runs.some(run => run.selected)) blocks.push(block)
      }
      const node = ref.node
      for (let child = node.firstChild; child && child.from < end; child = child.nextSibling) {
        if (child.to <= from) continue
        const callout = child.name === 'Link' && node.parent?.name === 'Blockquote' && child.from === node.from &&
          /^\[!\w+\]$/.test(state.sliceDoc(child.from, child.to))
        if (callout || /^(HeaderMark|TaskMarker|QuoteMark|Image|DisplayMath)$/.test(child.name)) {
          add(child.from)
          from = child.to
        }
      }
      add(end)
      return false
    },
  })
  return blocks
}

function activeMarks(runs: Run[], visual: boolean) {
  const active = new Set<MarkdownInlineFormat>()
  const first = runs.find(run => run.selected)
  if (!first) return active
  for (const [kind, mark] of first.marks) {
    if (kind === 'link') continue
    // In Source the selection must cover the entire visible span. Nested
    // delimiters between the selection and the parent don't count as text.
    if (runs.every(run => run.selected ? run.marks.has(kind) : visual || run.marks.get(kind) !== mark))
      active.add(kind)
  }
  return active
}

export function inlineSelection(state: EditorState, range: Range, visual: boolean) {
  const runs = selectedBlocks(state, range).flatMap(block => block.runs)
  return { formats: activeMarks(runs, visual), link: linkRange(runs, range) }
}

function linkRange(runs: Run[], range: Range): Range {
  const selected = runs.filter(run => run.selected)
  const first = selected[0]
  if (!first) return range
  const link = first.marks.get('link')
  if (link && selected.every(run => run.marks.get('link') === link)) return link
  let from = first.from
  let to = selected[selected.length - 1].to
  for (const mark of [...first.marks.values()].reverse()) if (mark.start === from && mark.end <= to) from = mark.from
  for (const mark of [...selected[selected.length - 1].marks.values()].reverse()) if (mark.end === to && mark.start >= from) to = mark.to
  return { from, to }
}

function sourcePair(state: EditorState, at: number, format: MarkdownInlineFormat): MarkdownEdit | null {
  const marker = markers[format]
  const before = at - marker.length
  const after = at + marker.length
  const node = syntaxTree(state).resolveInner(at, 1)
  if (node.from < at && node.to > at && node.name.endsWith('Mark')) return null
  if (before >= 0 && state.sliceDoc(before, after) === marker + marker) {
    if (node.name.endsWith('Mark')) return null
    return { changes: [{ from: before, to: after, insert: '' }], selection: { anchor: before, head: before } }
  }
  if (format === 'strike' || (format === 'bold' && !state.doc.lineAt(at).text.trim())) return null
  return { changes: [{ from: at, to: at, insert: marker + marker }], selection: { anchor: after, head: after } }
}

type Delimiter = { kind: Kind; open: string; close: string; last: number }

function delimiters(state: EditorState, runs: Run[], index: number, kind: Kind, last: number): Delimiter {
  const run = runs[index]
  const mark = run.marks.get(kind)!
  if (kind === 'link') {
    let open = state.sliceDoc(mark.from, mark.start)
    if (open === '[[' && runs.slice(index, last + 1).some(r => r.marks.size > 1))
      open += state.sliceDoc(mark.start, mark.end) + '|'
    return { kind, last, open, close: state.sliceDoc(mark.end, mark.to) }
  }
  if (kind === 'code') {
    const content = state.sliceDoc(run.from, run.to)
    const length = (content.match(/`+/g) ?? []).reduce((n, ticks) => Math.max(n, ticks.length + 1), 1)
    const ticks = '`'.repeat(length)
    const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : ''
    return { kind, last: index, open: ticks + pad, close: pad + ticks }
  }
  const intraword = (index > 0 && !run.space) || (last + 1 < runs.length && !runs[last + 1].space)
  const original = state.sliceDoc(mark.from, mark.start)
  const token = original && !intraword ? original : markers[kind]
  return { kind, last, open: token, close: token }
}

// Calculate each mark's extent once. Keep longer spans outside shorter
// spans, with link destinations outside formatting and code always inside.
function nesting(state: EditorState, runs: Run[]) {
  const ends = new Map<Kind, number>()
  const result: Delimiter[][] = []
  for (let i = runs.length - 1; i >= 0; i--) {
    const { marks } = runs[i]
    for (const kind of ends.keys()) if (!marks.has(kind)) ends.delete(kind)
    const opening: Delimiter[] = []
    for (const [kind, mark] of marks) {
      if (kind === 'link' && runs[i + 1]?.marks.get(kind) !== mark) ends.delete(kind)
      const last = ends.get(kind) ?? i
      ends.set(kind, last)
      if (kind === 'link' && runs[i - 1]?.marks.get(kind) === mark) continue
      opening.push(delimiters(state, runs, i, kind, last))
    }
    const priority = (d: Delimiter) => d.kind === 'link' ? runs.length : d.kind === 'code' ? -1 : d.last
    result[i] = opening.sort((a, b) => priority(b) - priority(a))
  }
  return result
}

export function editInline(state: EditorState, range: Range, format: MarkdownInlineFormat | null, visual: boolean): MarkdownEdit | null {
  const { from, to } = range
  if (from === to) return format ? sourcePair(state, from, format) : null
  const blocks = selectedBlocks(state, range)
  const remove = !format || activeMarks(blocks.flatMap(block => block.runs), visual).has(format)
  const changes: MarkdownEdit['changes'] = []
  let anchor = -1
  let head = -1
  let offset = 0
  for (const block of blocks) {
    const edit = editBlock(state, block, remove, format, visual)
    if (anchor < 0) anchor = offset + edit.selection.anchor
    head = offset + edit.selection.head
    for (const change of edit.changes) {
      changes.push(change)
      offset += change.insert.length - (change.to - change.from)
    }
  }
  return changes.length ? { changes, selection: { anchor, head } } : null
}

function editBlock(state: EditorState, block: ReturnType<typeof readRuns>, remove: boolean, format: MarkdownInlineFormat | null, visual: boolean) {
  const { runs, start, end, space } = block
  const escaped = new Set<Run>()
  let changed = false
  for (const run of runs) {
    if (!run.selected) continue
    if (remove) {
      for (const kind of run.marks.keys()) {
        if (kind === 'link' || (format && kind !== format)) continue
        if (visual && kind === 'code') escaped.add(run)
        run.marks.delete(kind)
        changed = true
      }
    } else if (format && !run.marks.has(format)) {
      run.marks.set(format, { kind: format, from: start, to: end, start, end })
      changed = true
    }
  }
  if (!changed) {
    const selected = runs.filter(run => run.selected)
    return { changes: [], selection: { anchor: selected[0].from, head: selected[selected.length - 1].to } }
  }
  return writeRuns(state, runs, start, end, space, escaped)
}

// Emit only the gaps between runs, preserving Yjs positions in unchanged text.
function writeRuns(state: EditorState, runs: Run[], start: number, end: number, space: string,
  escaped: Set<Run>): MarkdownEdit {
  const changes: MarkdownEdit['changes'] = []
  const ordered = nesting(state, runs)
  const stack: Delimiter[] = []
  let cursor = start
  let offset = 0
  let anchor = -1
  let head = -1
  function change(from: number, to: number, insert: string) {
    if (state.sliceDoc(from, to) === insert) return
    changes.push({ from, to, insert })
    offset += insert.length - (to - from)
  }
  for (let i = 0; i <= runs.length; i++) {
    const run = runs[i]
    const opening = ordered[i] ?? []
    let close = ''
    const split = stack.findIndex(d => d.last < i || opening[0]?.kind === 'link')
    if (split >= 0) close = stack.splice(split).reverse().map(d => d.close).join('')
    const next = opening.filter(d => !stack.some(active => active.kind === d.kind))
    stack.push(...next)
    change(cursor, run?.from ?? end, close + (run?.space ?? space) + next.map(d => d.open).join(''))
    if (!run) break
    if (run.selected) {
      if (anchor < 0) anchor = run.from + offset
      if (escaped.has(run)) {
        for (const m of state.sliceDoc(run.from, run.to).matchAll(/[\\`*_~[\]<>]/g))
          change(run.from + m.index, run.from + m.index, '\\')
      }
      head = run.to + offset
    }
    cursor = run.to
  }
  return { changes, selection: { anchor, head } }
}
