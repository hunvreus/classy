import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { Transaction, type ChangeSpec, type EditorState, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { canEdit, isEscaped, singleEdit, type Edit } from './helpers'
import { lineEnd } from './line-endings'
import { cellChange, inlineCellText, plainCellText } from './table-clipboard'
import { deleteTable } from './table-commands'
import {
  activeCell,
  afterPosition,
  cursor,
  jump,
  restoreCaret,
  selectedRectangle,
  selectTable,
  tableTarget,
  type SelectedTable,
} from './table-selection'
import { cellAt, deletionStart, positionAt, tableNode, tableOnLine } from './tables'

function escapesNext(doc: Text, pos: number) {
  const line = doc.lineAt(pos)
  return isEscaped(line.text, pos - line.from)
}

// A backslash next to a pipe can turn a divider into text or vice versa.
// Keep the original pipe's role without replacing neighboring content.
function preservePipe(state: EditorState, from: number, to: number, result: Text, end: number) {
  const { doc } = state
  if (!/[\\|]/.test(doc.sliceString(to, to + 1))) return
  if (escapesNext(doc, to) === escapesNext(result, end)) return
  const cell = activeCell(state, { from, to })
  if (!cell) return
  const tail = doc.sliceString(to, cell.end + 1).match(/^\\*\|/)
  if (!tail) return
  const pipe = to + tail[0].length - 1
  return { from: end + pipe - to, insert: pipe === cell.end ? ' ' : '\\' }
}

// CodeMirror uses the same clipboard filter for paste and drag. Only the
// transaction knows the destination and the deleted source of a move.
function transferText(tr: Transaction) {
  const state = tr.startState
  const moving = tr.isUserEvent('move.drop')
  const source = moving && activeCell(state)
  const fixes: ChangeSpec[] = []
  tr.changes.iterChanges((from, to, start, end, text) => {
    const cell = activeCell(state, { from, to })
    if (!cell && !source) return
    const raw = text.toString()
    if (raw) {
      const insert = cell ? inlineCellText(state, from, raw) : plainCellText(raw)
      if (insert !== raw) fixes.push({ from: start, to: end, insert })
    } else if (cell && from === cell.from && to === cell.to) {
      const { insert } = cellChange(state, cell, '')
      if (insert) fixes.push({ from: start, insert })
    }
    const pipe = cell && preservePipe(state, from, to, tr.newDoc, end)
    if (pipe) fixes.push(pipe)
  })
  return fixes.length ? [tr, { changes: fixes, sequential: true }] : null
}

export const tableInput = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view
  const { main } = state.selection
  if (!canEdit(state)) return false
  if (state.selection.ranges.length > 1) {
    if (!text || !selectedRectangle(state)) return false
    const at = positionAt(state, main.from)
    if (!at) return false
    const change = cellChange(state, cellAt(at), text)
    view.dispatch({
      changes: change,
      selection: { anchor: change.anchor },
      userEvent: 'input.type',
    })
    return true
  }
  // At the end of a block wrapper the browser's DOM diff can include
  // the rest of the cell and omit the line break after the grid.
  if (
    from === main.from &&
    to > main.to &&
    state.doc.lineAt(from).to + 1 === to &&
    activeCell(state, { from, to: main.to })
  ) {
    const tail = state.sliceDoc(main.to, to - 1)
    if (!text.endsWith(tail)) return false
    text = text.slice(0, text.length - tail.length)
    to = main.to
  } else if (!text.includes('|') || !activeCell(state, { from, to })) {
    return false
  }
  const insert = inlineCellText(state, from, text)
  view.dispatch({
    changes: { from, to, insert },
    selection: cursor(from + insert.length, -1),
    userEvent: view.composing ? 'input.type.compose' : 'input.type',
    scrollIntoView: true,
  })
  return true
})

function firstCell(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (line.from !== pos) return
  const table = tableOnLine(state, line)
  if (table?.from === pos) return table.rows[0].cells[0]
}

function lastCell(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (lineEnd(line) !== pos) return
  const table = tableOnLine(state, line)
  if (table?.to === pos) return { from: table.from, cell: table.rows.at(-1)!.cells.at(-1)! }
}

function separateAbove(tr: Transaction, at: number) {
  const line = tr.newDoc.lineAt(at)
  if (line.from === at && (line.number === 1 || !tr.newDoc.line(line.number - 1).text.trim())) return tr
  const insert = line.from === at ? '\n' : '\n\n'
  return [tr, { changes: { from: at, insert }, selection: tr.newSelection, sequential: true }]
}

function jumpPastTable(state: EditorState, row: number) {
  const { doc } = state
  const next = doc.line(row + 1)
  if (next.number === doc.lines || next.text.trim()) return jump(next.from)
  return jump(doc.line(next.number + 1).from)
}

// Native word/line deletion can cross concealed delimiters. Limit a deletion
// originating in one cell to its value, including cuts and the last character.
function protectCell(state: EditorState, edit: Edit) {
  const cell = activeCell(state)
  if (!cell) return
  // A just-typed trailing space is still visible under the caret even though
  // Markdown trims it. Don't clamp Backspace back to the trimmed value.
  const { main } = state.selection
  let from = Math.max(Math.min(deletionStart(cell), main.from), edit.from)
  let to = Math.min(Math.max(cell.to, main.to), edit.to)
  if (from >= to) return []
  // Native deletions and cuts can bypass the editor's atomic ranges.
  if (from > cell.from && state.sliceDoc(from - 1, from + 1) === '\\|') from--
  if (to < cell.to && state.sliceDoc(to - 1, to + 1) === '\\|') to++
  const change =
    from <= cell.from && to >= cell.to
      ? cellChange(state, { ...cell, from, to }, '')
      : { from, to, insert: '', anchor: from }
  if (from === edit.from && to === edit.to && !change.insert) return
  const spec = { changes: change, selection: { anchor: change.anchor }, userEvent: 'delete.selection' }
  // After a deletion, the text to the left of the join is the original prefix.
  const pipe = !change.insert && preservePipe(state, from, to, state.doc, from)
  return pipe ? [spec, { changes: pipe, sequential: true }] : spec
}

// Markdown consumes prose as another row unless a blank line separates it.
function separator(doc: Text, end: number) {
  const row = doc.lineAt(end)
  if (lineEnd(row) > end) return { from: end, insert: '\n\n' }
  if (row.number < doc.lines && doc.line(row.number + 1).text.trim()) return { from: row.to + 1, insert: '\n' }
}

// Removing a heading, quote or list prefix immediately below a table can
// make GFM consume the paragraph as a row. Let the grammar decide, including
// commands that remove both opening and closing heading marks.
function keepFollowingBlock(tr: Transaction, from: number) {
  const state = tr.startState
  const line = state.doc.lineAt(from)
  if (line.number === 1 || !line.text.trim() || !tr.changes.touchesRange(line.from, line.from + 3)) return
  const end = lineEnd(state.doc.line(line.number - 1))
  if (!lastCell(state, end) || tr.changes.mapPos(line.from) !== line.from) return
  const tree = ensureSyntaxTree(tr.state, Math.min(line.from + 1, tr.newDoc.length), 20) ?? syntaxTree(tr.state)
  const block = tableNode(tree, tr.newDoc.lineAt(line.from))
  if (block && block.from < line.from) return [tr, { changes: { from: end, insert: '\n' }, sequential: true }]
}

function selectedEdit(tr: Transaction, target: SelectedTable) {
  const { startState: state } = tr
  const { main } = state.selection
  if (tr.isUserEvent('delete')) return deleteTable(state, main) ?? []
  const event = tr.annotation(Transaction.userEvent)
  // A single Backspace selects the grid. Typing, Enter or paste should resume
  // at the original caret instead of replacing it. A format command is deliberate.
  if (!target.byBackspace || !(event === 'input' || tr.isUserEvent('input.type') || tr.isUserEvent('input.paste')))
    return tr
  const edit = singleEdit(tr.changes)
  if (!edit || edit.from !== main.from || edit.to !== main.to) return tr
  // At compositionstart CodeMirror first clears a multiline selection in
  // a standalone input transaction. Restore the caret before the IME writes.
  if (!edit.inserted) return restoreCaret(target, main.to)
  const insert = tr.newDoc.slice(edit.from, edit.from + edit.inserted)
  const changes = state.changes({ from: target.caret, insert })
  const spec = {
    changes,
    selection: { anchor: target.caret + insert.length },
    userEvent: event === 'input' ? 'input.type' : event,
    scrollIntoView: true,
  }
  const gap = separator(changes.apply(state.doc), main.to)
  return gap ? [spec, { changes: gap, sequential: true }] : spec
}

function protectEdges(tr: Transaction, { from, to, inserted }: Edit) {
  const state = tr.startState
  const {
    doc,
    selection: { main },
  } = state
  const deleting = tr.isUserEvent('delete')
  const drop = tr.isUserEvent('input.drop')
  const outside = afterPosition(state)
  const backspace = main.empty && tr.isUserEvent('delete.backward') && !inserted

  // A range extending to the first column from above owns the preceding
  // line break. Replacing it must not join the new text to the header.
  if (!main.empty && main.to === to && firstCell(state, to)) return separateAbove(tr, from + inserted)

  // Navigation and clicks outside a grid can land beyond its hidden pipes.
  if (main.empty) {
    const first = firstCell(state, main.head)
    if (first && first.start > main.head) {
      if (deleting) return jump(first.from)
      if (from === main.head && to === from) return separateAbove(tr, from + inserted)
    }
    const last = lastCell(state, main.head)
    if (last && deleting && from < main.head && (last.cell.end < main.head || outside === main.head))
      return backspace ? selectTable(last.from, main.head, 'below') : jump(last.cell.to)
  }

  let end = from
  let last = lastCell(state, end)
  if (last) {
    // Without a trailing pipe the same position belongs to the editable cell.
    if (main.empty && last.cell.end === end && outside !== end && !deleting && !drop) return tr
  } else {
    const line = doc.lineAt(from)
    if (line.number === 1 || line.text.trim()) return tr
    end = lineEnd(doc.line(line.number - 1))
    last = lastCell(state, end)
    if (!last) return tr
  }

  const gap = separator(tr.newDoc, end)
  if (deleting && !inserted && !doc.sliceString(from, to).trim()) {
    const atEnd = to === doc.length && doc.lineAt(from).number < doc.lineAt(to).number
    if (backspace && (gap || from === end || atEnd)) return selectTable(last.from, end, 'below')
    if (gap)
      return tr.isUserEvent('delete.forward') ? jumpPastTable(state, doc.lineAt(end).number) : jump(last.cell.to)
  }
  return gap ? [tr, { changes: gap, sequential: true }] : tr
}

export function tableChanges(tr: Transaction) {
  const state = tr.startState
  const target = state.field(tableTarget)
  if (target?.kind === 'table') return selectedEdit(tr, target)
  if (state.selection.ranges.length !== 1) return tr
  if (tr.isUserEvent('input.table') || tr.isUserEvent('input.paste.table')) return tr
  if (
    tr.isUserEvent('input.paste') ||
    tr.isUserEvent('move.drop') ||
    (tr.isUserEvent('input.drop') && tr.selection)
  ) {
    if (!canEdit(state)) return tr
    const transfer = transferText(tr)
    if (transfer) return transfer
  }
  const deleting = tr.isUserEvent('delete')
  if (!deleting && !tr.isUserEvent('input')) return tr
  const edit = singleEdit(tr.changes)
  if (deleting || tr.isUserEvent('input.format')) {
    const block = keepFollowingBlock(tr, edit?.from ?? state.selection.main.from)
    if (block) return block
  }
  if (!edit) return tr

  // Commands inserting links or files at the caret need a paragraph too.
  // Keep deliberate range replacements and structural changes intact.
  const { from, to, inserted } = edit
  if (
    !deleting &&
    !tr.isUserEvent('input.type') &&
    !tr.isUserEvent('input.paste') &&
    (from !== to || (!state.selection.main.empty && !tr.isUserEvent('input.drop')))
  )
    return tr
  if (deleting && !inserted) {
    const limited = protectCell(state, edit)
    if (limited) return limited
  }
  if (!canEdit(state)) return tr
  const pipe = preservePipe(state, from, to, tr.newDoc, from + inserted)
  if (pipe) return [tr, { changes: pipe, sequential: true }]
  return protectEdges(tr, edit)
}
