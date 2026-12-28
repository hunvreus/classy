import { hasVisualEmphasis, togglePending } from './visual-emphasis'
import { editInline, inlineSelection, type MarkdownInlineFormat } from './inline-format'
import { canEdit } from './helpers'
import { EditorSelection } from '@codemirror/state'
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
  const doc = view.state.doc.toString()
  const edit = indentListItems(doc, selection.from, selection.to, direction)

  if (!edit) {
    return false
  }

  return applyMarkdownEdit(view, edit)
}

export function readMarkdownSelectionState(view: EditorView, selection: { from: number; to: number } = view.state.selection.main): MarkdownSelectionState {
  const doc = view.state.doc.toString()

  const { formats, link } = inlineSelection(view.state, selection, hasVisualEmphasis(view.state))
  return {
    blockFormat: detectSelectionBlockFormat(doc, selection.from, selection.to),
    bold: formats.has('bold'),
    italic: formats.has('italic'),
    code: formats.has('code'),
    linkUrl: selectedLinkUrl(doc, link.from, link.to),
  }
}
