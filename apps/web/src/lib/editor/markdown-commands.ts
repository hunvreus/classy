import { hasVisualEmphasis, togglePending } from './visual-emphasis'
import { editInline, inlineSelection, type MarkdownInlineFormat } from './inline-format'
import { canEdit } from './helpers'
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
  const selection = view.state.selection.main
  const doc = view.state.doc.toString()

  return applyMarkdownEdit(view, formatBlock(doc, selection.from, selection.to, format))
}

export function toggleInlineMath(view: EditorView) {
  const range = view.state.selection.main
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

  if (!edit) {
    return false
  }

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
    if ((node.name === 'Blockquote' || node.name === 'DisplayMath') && last.to <= node.to) {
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
    bold: formats.has('bold'),
    italic: formats.has('italic'),
    code: formats.has('code'),
    linkUrl: block === 'code-block' || link.to > line.to ? '' : selectedLinkUrl(line.text, link.from - line.from, link.to - line.from),
  }
}
