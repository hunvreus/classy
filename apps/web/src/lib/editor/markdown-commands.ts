import { hasVisualEmphasis, togglePending } from './visual-emphasis'
import { editInline, inlineSelection, type MarkdownInlineFormat } from './inline-format'
import { canEdit, occupiesWholeLines } from './helpers'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import {
  detectSelectionBlockFormat,
  formatBlock,
  formatLink,
  unlink,
  indentListItems,
  selectedLinkUrl,
  type MarkdownBlockFormat,
  type MarkdownEdit,
} from '@/lib/editor/markdown-format'

export type MarkdownSelectionState = {
  blockFormat: MarkdownBlockFormat
  canFormatMath: boolean
  bold: boolean
  italic: boolean
  code: boolean
  linkUrl: string
}

function applyMarkdownEdit(view: EditorView, edit: MarkdownEdit | null, scrollIntoView = true) {
  if (!canEdit(view.state)) return false
  if (!edit) {
    view.focus()
    return false
  }

  view.dispatch({
    changes: edit.changes,
    userEvent: 'input.format',
    selection: EditorSelection.range(edit.selection.anchor, edit.selection.head),
    scrollIntoView,
  })
  view.focus()
  return true
}

export function formatMarkdownBlock(view: EditorView, format: MarkdownBlockFormat) {
  const { state } = view
  const { from, to } = state.selection.main
  const tree = ensureSyntaxTree(state, state.doc.lineAt(to).to, 50)
  return !!tree && applyMarkdownEdit(view, formatBlock(state.doc.toString(), from, to, format, tree))
}

function canFormatMath(state: EditorState, { from, to }: { from: number; to: number }) {
  if (from === to || state.doc.lineAt(from).to < to) return false
  const tree = ensureSyntaxTree(state, to, 50)
  if (!tree) return false
  let allowed = true
  tree.iterate({ from, to, enter(node) {
    if (node.to <= from || node.from >= to) return false
    if (['FencedCode', 'CodeBlock', 'InlineCode', 'Frontmatter', 'DisplayMath'].includes(node.name)) {
      allowed = false
      return false
    }
  } })
  return allowed
}

export function toggleInlineMath(view: EditorView) {
  const range = view.state.selection.main
  if (!canFormatMath(view.state, range)) return false
  const selected = view.state.sliceDoc(range.from, range.to)
  const text = selected.trim()
  if (!text || selected.includes('\n')) return false
  const from = range.from + selected.length - selected.trimStart().length
  const to = from + text.length
  const wrapped = /^\$[^$]+\$$/.test(text)
  const insert = wrapped ? text.slice(1, -1) : '$' + text + '$'
  return applyMarkdownEdit(view, {
    changes: [{ from, to, insert }],
    selection: { anchor: from, head: from + insert.length },
  })
}

export function formatMarkdownLink(view: EditorView, url: string, wiki = false) {
  const selection = inlineSelection(view.state, view.state.selection.main, hasVisualEmphasis(view.state)).link
  const doc = view.state.doc.toString()

  const edit = formatLink(doc, selection.from, selection.to, url, wiki)
  return applyMarkdownEdit(view, edit, edit?.selection.anchor !== edit?.selection.head)
}

export function unlinkMarkdown(view: EditorView) {
  const { from, to } = inlineSelection(view.state, view.state.selection.main, hasVisualEmphasis(view.state)).link
  return applyMarkdownEdit(view, unlink(view.state.doc.toString(), from, to))
}

export function clearMarkdownInline(view: EditorView) {
  return toggleMarkdownInline(view, null)
}

export function toggleMarkdownInline(view: EditorView, format: MarkdownInlineFormat | null) {
  const { state } = view
  if (!canEdit(state)) return false
  const visual = hasVisualEmphasis(state)
  if (visual && format && format !== 'code' && state.selection.main.empty)
    return togglePending(view, format)
  const transaction = state.changeByRange(range => {
    const edit = editInline(state, range, format, visual)
    if (!edit) return { range }
    const { anchor, head } = edit.selection
    const forward = range.anchor <= range.head
    return { changes: edit.changes, range: forward ? EditorSelection.range(anchor, head) : EditorSelection.range(head, anchor) }
  })
  view.dispatch({ ...transaction, scrollIntoView: true, userEvent: 'input.format' })
  view.focus()
  return true
}

export function indentMarkdownList(view: EditorView, direction: 'in' | 'out') {
  const selection = view.state.selection.main
  const { state } = view
  const tree = ensureSyntaxTree(state, selection.to, 20)
  if (!tree) return false
  const edit = indentListItems(state.doc.toString(), selection.from, selection.to, direction, tree)

  if (!edit?.changes.length) return false
  return applyMarkdownEdit(view, edit)
}

// The toolbar runs while a selection is moving. Inspect the touched lines
// and enclosing block without flattening or parsing the whole note.
function blockFormat(state: EditorState, from: number, to: number) {
  const { doc } = state
  const first = doc.lineAt(from)
  const last = doc.lineAt(to > from && doc.lineAt(to).from === to ? to - 1 : to)
  let node = syntaxTree(state).resolve(from, from === first.to ? -1 : 1)
  while (node.parent) {
    if (node.name === 'FencedCode' && last.to <= node.to) return 'code-block'
    if (node.name === 'DisplayMath' && to <= node.to && occupiesWholeLines(doc, node.from, node.to)) return 'math'
    if (node.name === 'Blockquote' && last.to <= node.to) {
      const start = doc.lineAt(node.from).from
      return detectSelectionBlockFormat(state.sliceDoc(start, node.to), from - start, to - start)
    }
    node = node.parent
  }
  const text = first.from === last.from ? first.text : state.sliceDoc(first.from, last.to)
  return detectSelectionBlockFormat(text, from - first.from, to - first.from)
}

export function readMarkdownSelectionState(view: EditorView, selection: { from: number; to: number } = view.state.selection.main): MarkdownSelectionState {
  const { state } = view
  const { formats, link } = inlineSelection(state, selection, hasVisualEmphasis(state))
  const block = blockFormat(state, selection.from, selection.to)
  const line = state.doc.lineAt(link.from)
  return {
    blockFormat: block,
    canFormatMath: canFormatMath(state, selection),
    bold: formats.has('bold'),
    italic: formats.has('italic'),
    code: formats.has('code'),
    linkUrl: block === 'code-block' || link.to > line.to ? '' : selectedLinkUrl(line.text, link.from - line.from, link.to - line.from),
  }
}
