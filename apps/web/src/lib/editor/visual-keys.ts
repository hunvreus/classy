import { lineEnd } from './line-endings'
import { splitWikilink } from '@classy/contracts/link-target'
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, Prec, EditorState } from '@codemirror/state'
import { Direction, keymap, type EditorView } from '@codemirror/view'
import { adjacentLine, blockRange, canEdit, isBlockedContext, singleEdit } from './helpers'
import { inlineMark, type InlineSpan } from './inline-format'
import { deleteInline } from './inline-delete'
import { imageEdge, moveAcrossImage, selectedImage } from './file-embed'
import { tableKey } from './table-keys'
import { referenceHref } from './references'
import { firstTableCell } from './tables'
import { tablePosition } from './table-selection'

function linkAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (!line.text.includes('[') || isBlockedContext(state, pos)) return
  for (const match of line.text.matchAll(/(?<![!\\])\[\[([^\[\]]+)\]\]/g)) {
    const from = line.from + match.index
    const to = from + match[0].length
    if (pos <= from || pos >= to) continue
    const { target, alias } = splitWikilink(match[1])
    if (!target || alias === '') continue
    const open = '[[' + target + '|'
    return { from, to, start: from + (alias ? open.length : 2), end: to - 2, open, close: ']]', alias: !alias }
  }
  let node = syntaxTree(state).resolveInner(pos, -1)
  while (node.parent && node.name !== 'Link') node = node.parent
  if (node.name !== 'Link' || node.from < line.from || node.to > line.to) return
  const mark = inlineMark(state, node)
  if (!mark || mark.from !== node.from || pos < mark.start || pos > mark.end) return
  const label = node.getChild('LinkLabel')
  const direct = node.getChild('URL')
  if (!direct && !referenceHref(state, node)) return
  const close =
    direct || (label && label.to > label.from + 2)
      ? state.sliceDoc(mark.end, node.to)
      : '][' + state.sliceDoc(mark.start, mark.end) + ']'
  return { from: node.from, to: node.to, start: mark.start, end: mark.end, open: '[', close, alias: false }
}

function breakLink(view: EditorView) {
  const { state } = view
  const { main, ranges } = state.selection
  if (!main.empty || ranges.length !== 1 || !canEdit(state) || tablePosition(state)) return false
  const link = linkAt(state, main.head)
  if (!link) return false
  const { from, to, start, end, open, close } = link
  const pos = main.head
  if (pos >= end) {
    // Let the normal Enter bindings continue lists, tasks and blockquotes
    // from past the hidden destination, just as for plain text.
    view.dispatch({ selection: { anchor: to }, userEvent: 'select' })
    return false
  }
  let closing = ''
  let opening = ''
  let node = syntaxTree(state).resolveInner(pos, -1)
  while (node.parent && node.from >= start && node.to <= end) {
    const mark = inlineMark(state, node)
    if (mark && mark.start < pos && pos < mark.end) {
      closing += state.sliceDoc(mark.end, mark.to)
      opening = state.sliceDoc(mark.from, mark.start) + opening
    }
    node = node.parent
  }
  const edge = pos <= start
  const at = edge ? from : pos
  const insert = edge ? '\n' : closing + close + '\n' + open + opening
  const prefix = !edge && link.alias ? open.slice(2) : ''
  const changes = [
    { from: start, to: start, insert: prefix },
    { from: at, to: at, insert },
  ]
  // Both halves need the original label for shortcut and collapsed references.
  if (!edge && state.sliceDoc(end, to) !== close) changes.push({ from: end, to, insert: close })
  view.dispatch({
    changes,
    selection: { anchor: at + insert.length + prefix.length },
    scrollIntoView: true,
    userEvent: 'input.type',
  })
  return true
}

// The outside caret at a document boundary is temporary. Keep the block
// on its own line with the first edit, in the same undo step as the text.
export const blockBoundaryInput = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !(tr.isUserEvent('input.type') || tr.isUserEvent('input.paste'))) return tr
  const { doc, selection } = tr.startState
  const { head, empty } = selection.main
  if (!empty || selection.ranges.length !== 1) return tr
  const line = doc.lineAt(head)
  if (head !== line.from && head !== lineEnd(line)) return tr
  if (!tr.startState.field(imageEdge)) {
    if (!line.text.includes('$$')) return tr
    const block = blockRange(tr.startState, line)
    if (!block || (head > block.anchor && head < block.head)) return tr
  }
  const edit = singleEdit(tr.changes)
  if (!edit || edit.from !== head || edit.to !== head || !edit.inserted) return tr
  const before = head === line.from
  const at = before ? head + edit.inserted : head
  const edge = before ? at - 1 : at
  if (tr.newDoc.sliceString(edge, edge + 1) === '\n') return tr
  return [tr, { changes: { from: at, insert: '\n' }, sequential: true }]
})

function blockKey(view: EditorView, key: string) {
  const { state } = view
  const { main, ranges } = state.selection
  if (ranges.length !== 1) return false
  const { doc } = state
  const first = doc.lineAt(main.from)
  const forward = ['ArrowDown', 'ArrowRight', 'Delete'].includes(key)
  const remove = key === 'Backspace' || key === 'Delete'
  if (remove && !canEdit(state)) return false
  if (main.empty) {
    if (key === 'Enter') {
      const side = state.field(imageEdge)
      if (!side || !canEdit(state)) return false
      view.dispatch({
        changes: { from: main.head, insert: '\n' },
        selection: { anchor: main.head + Number(side === 'after') },
        scrollIntoView: true,
        userEvent: 'input.type',
      })
      return true
    }
    // At either end of a note the outside caret shares a position with
    // the widget. Backspace/Delete must still select before removing it.
    if (main.head === (forward ? first.from : lineEnd(first))) {
      const current = blockRange(state, first)
      if (current && (forward ? main.head <= current.anchor : main.head >= current.head)) {
        view.dispatch({ selection: current, userEvent: 'select.block', scrollIntoView: true })
        return true
      }
    }
    const vertical = key === 'ArrowDown' || key === 'ArrowUp'
    if (!vertical && main.head !== (forward ? lineEnd(first) : first.from)) return false
    // Arrows cross hidden code fences. Deletion only touches adjacent Markdown.
    const line = adjacentLine(state, first, forward, !remove)
    const selection = line && blockRange(state, line)
    if (!selection) return false
    if (vertical && doc.lineAt(view.moveVertically(main, forward).head).number === first.number) return false
    view.dispatch({ selection, userEvent: 'select.block', scrollIntoView: true })
    return true
  }
  const block = blockRange(state, first)
  if (!block || main.from !== block.anchor || main.to !== block.head) return false
  const last = doc.lineAt(main.to)
  if (remove) {
    const to = Math.min(doc.length, last.to + 1)
    view.dispatch({ changes: { from: first.from, to }, selection: { anchor: first.from }, userEvent: 'delete' })
  } else if (key === 'Enter') {
    if (!canEdit(state)) return false
    const end = lineEnd(last)
    view.dispatch({
      changes: { from: end, insert: '\n' },
      selection: { anchor: end + 1 },
      userEvent: 'input.type',
    })
  } else {
    const line = adjacentLine(state, forward ? last : first, forward)
    if (!line) {
      view.dispatch({ selection: { anchor: forward ? doc.length : 0 }, userEvent: 'select' })
      return true
    }
    const next = blockRange(state, line)
    const selection = next ?? { anchor: forward ? firstTableCell(state, line) ?? line.from : lineEnd(line) }
    view.dispatch({ selection, scrollIntoView: true, userEvent: next ? 'select.block' : 'select' })
  }
  return true
}

export const visualKeys = Prec.highest(
  keymap.of([
    { key: 'Enter', run: breakLink },
    ...['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', 'Delete', 'Backspace'].map((key) => ({
      key,
      run: (view: EditorView) => blockKey(view, key),
    })),
  ]),
)

// Atomic ranges skip the contents of a marker but still stop on both edges.
// Step over adjacent hidden delimiters before moving one visible grapheme.
function moveInline(view: EditorView, spans: InlineSpan[], right: boolean, extend: boolean) {
  const { main, ranges } = view.state.selection
  if (ranges.length !== 1) return false
  const forward = right === (view.textDirectionAt(main.head) === Direction.LTR)
  if (!extend && moveAcrossImage(view, forward, 'horizontal')) return true
  if (!spans.length) return false
  function skip(pos: number, exitingOnly: boolean) {
    for (;;) {
      const span = spans.find((s) =>
        forward
          ? s.end === pos || (!exitingOnly && s.from === pos)
          : s.start === pos || (!exitingOnly && s.to === pos),
      )
      if (!span) return pos
      const next = forward ? (pos === span.end ? span.to : span.start) : pos === span.start ? span.from : span.end
      if (next === pos) return pos
      pos = next
    }
  }
  if (!main.empty && !extend) {
    const edge = forward ? main.to : main.from
    const head = skip(edge, true)
    if (head === edge) return false
    view.dispatch({ selection: EditorSelection.cursor(head), scrollIntoView: true, userEvent: 'select' })
    return true
  }
  const start = skip(main.head, false)
  const cursor = start === main.head ? main : EditorSelection.cursor(start)
  // Skipping closing markup can itself bring the caret to a cell boundary.
  if (start !== main.head) {
    const key = forward ? 'ArrowRight' : 'ArrowLeft'
    const step = extend
      ? tableKey(view.state, 'Shift-' + key, EditorSelection.range(main.anchor, start))
      : tableKey(view.state, key, cursor)
    if (step) {
      view.dispatch(step)
      return true
    }
  }
  const moved = view.moveByChar(cursor, forward)
  const head = extend ? moved.head : skip(moved.head, true)
  if (start === main.head && head === moved.head) return false
  const anchor = main.empty ? start : main.anchor
  view.dispatch({
    selection: extend ? EditorSelection.range(anchor, head) : EditorSelection.cursor(head),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

export const imageKeys = Prec.highest(
  keymap.of([
    { key: 'ArrowDown', run: (view) => moveAcrossImage(view, true, 'vertical') },
    { key: 'ArrowUp', run: (view) => moveAcrossImage(view, false, 'vertical') },
  ]),
)

// The renderer supplies the spans currently visible in this view. Block
// commands handle their markers before we attempt inline edits.
export function inlineKeys(spans: (view: EditorView) => InlineSpan[]) {
  return Prec.highest(
    keymap.of([
      ...['ArrowLeft', 'ArrowRight'].map((key) => ({
        key,
        run: (view: EditorView) => moveInline(view, spans(view), key === 'ArrowRight', false),
        shift: (view: EditorView) => moveInline(view, spans(view), key === 'ArrowRight', true),
      })),
      ...['Backspace', 'Delete'].map((key) => ({
        key,
        run(view: EditorView) {
          if (view.state.selection.ranges.length === 1 && canEdit(view.state) && selectedImage(view)) {
            const { from, to } = view.state.selection.main
            view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete' })
            return true
          }
          return deleteInline(view, spans(view), key === 'Delete')
        },
      })),
    ]),
  )
}
