import {
  EditorSelection,
  Prec,
  Text,
  type EditorState,
  type SelectionRange,
  type TransactionSpec,
} from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { canEdit } from './helpers'
import { lineEnd } from './line-endings'
import { shortcuts } from './shortcuts'
import { replaceCells } from './table-clipboard'
import { deleteTable, tableEdit } from './table-commands'
import {
  activeCell,
  afterTable,
  extendCells,
  jump,
  restoreCaret,
  selectAllInTable,
  selectedBlock,
  selectedRectangle,
  tablePosition,
  tableTarget,
} from './table-selection'
import {
  cellAt,
  contains,
  deletionStart,
  firstTableCell,
  tableOnLine,
  type Table,
  type TablePosition,
} from './tables'

const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
const ends = ['Home', 'End', 'Mod-ArrowLeft', 'Mod-ArrowRight']
const shiftArrows = arrows.map((key) => 'Shift-' + key)
const shiftEnds = ['Shift-Home', 'Shift-End', 'Mod-Shift-ArrowLeft', 'Mod-Shift-ArrowRight']
const startKeys = ['Home', 'Mod-ArrowLeft', 'Shift-Home', 'Mod-Shift-ArrowLeft']
const clear = ['Backspace', 'Delete', 'Mod-Backspace', 'Mod-Delete']

function leaveTable(state: EditorState, { from, to }: Pick<Table, 'from' | 'to'>, key: string) {
  const { doc } = state
  if (key === 'ArrowUp' || key === 'ArrowLeft') {
    const first = doc.lineAt(from)
    return jump(first.number > 1 ? lineEnd(doc.line(first.number - 1)) : (firstTableCell(state, first) ?? from))
  }
  const last = doc.lineAt(to).number
  return last < doc.lines ? jump(doc.line(last + 1).from) : afterTable(to, key === 'ArrowDown')
}

function beforeTable(state: EditorState, key: string, head: number): TransactionSpec | null {
  if (key !== 'ArrowRight' && key !== 'Delete' && key !== 'Backspace') return null
  const { doc } = state
  const line = doc.lineAt(head)
  if (line.number === doc.lines) return null
  const blank = !line.text.trim()
  if (key !== 'Backspace' && head < lineEnd(line)) return null
  // End can put the caret after the hidden carriage return on Windows.
  if (key === 'Backspace' && (!blank || (head !== line.from && lineEnd(line) !== line.from))) return null

  // Delete can remove the separator from either the paragraph or the blank line.
  const next = doc.line(line.number + 1)
  const header =
    key === 'Delete' && !blank && !next.text.trim() && next.number < doc.lines ? doc.line(next.number + 1) : next
  const first = firstTableCell(state, header)
  if (first === null) return null
  if (key === 'ArrowRight' || !blank) return jump(first)

  const previous = line.number > 1 ? doc.line(line.number - 1) : null
  // Between two grids, let the trailing-edge guard select the preceding one.
  if (key === 'Backspace' && previous && tableOnLine(state, previous)) return null
  if (previous?.text.trim()) return jump(key === 'Backspace' ? lineEnd(previous) : first)
  if (key === 'Backspace') return null
  // Remove an excess line without crossing the hidden opening pipe.
  return {
    changes: { from: line.from, to: next.from },
    selection: { anchor: previous ? lineEnd(previous) : first - next.from },
    userEvent: 'delete.forward',
  }
}

// The previous Markdown line may be the hidden separator of a header-only table.
function lastCellAbove(state: EditorState, head: number) {
  const line = state.doc.lineAt(head)
  if (line.number === 1 || head !== line.from) return null
  const table = tableOnLine(state, state.doc.line(line.number - 1))
  return table ? jump(table.rows.at(-1)!.cells.at(-1)!.to, -1) : null
}

function outsideKey(state: EditorState, key: string, head: number) {
  const target = state.field(tableTarget, false)
  if (target?.kind === 'after' && arrows.includes(key)) {
    const table = tableOnLine(state, state.doc.lineAt(head))
    if (table?.to === head) {
      const cells = table.rows.at(-1)!.cells
      if (key === 'ArrowLeft') return jump(cells.at(-1)!.to, -1)
      if (key === 'ArrowUp' && target.below) return jump(cells[0].from)
      if (key === 'ArrowDown' || key === 'ArrowRight') return leaveTable(state, table, key)
    }
  }
  return key === 'ArrowLeft' ? lastCellAbove(state, head) : beforeTable(state, key, head)
}

// Start a paragraph two lines below the table, leaving a blank separator
// before any following block. Four line breaks occupy up to eight UTF-16
// positions with CRLF. CodeMirror maps newly inserted breaks separately.
function exitTable(state: EditorState, table: Table) {
  const { doc } = state
  const breaks = doc.sliceString(table.to, table.to + 8).match(/^(?:\r?\n)*/)?.[0] ?? ''
  const count = breaks.split('\n').length - 1
  const from = table.to + breaks.length
  const needed = from === doc.length ? 2 : 4
  const anchor = count >= 2 ? doc.line(doc.lineAt(table.to).number + 2).from : from + 2 - count
  if (count >= needed) return jump(anchor)
  return {
    changes: { from, insert: Text.of(Array(needed - count + 1).fill('')) },
    selection: { anchor },
    userEvent: 'input.table',
    scrollIntoView: true,
  }
}

function cellKey(
  state: EditorState,
  at: TablePosition,
  selection: SelectionRange,
  key: string,
): TransactionSpec | null {
  const { table, row, col } = at
  const { rows } = table
  const cell = cellAt(at)
  // Page navigation can land on the invisible outer pipe.
  if (!contains(cell, selection.from, selection.to)) {
    if (!selection.empty) return null
    if (key === 'ArrowRight' && selection.head < cell.start) return jump(cell.from)
    if (key === 'ArrowLeft' && selection.head > cell.end) return jump(cell.to)
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && !ends.includes(key)) return null
  }
  const prev = rows[row].cells[col - 1] ?? rows[row - 1]?.cells.at(-1)
  const next = rows[row].cells[col + 1] ?? rows[row + 1]?.cells[0]
  switch (key) {
    case 'Tab':
      return next ? jump(next.to) : tableEdit(state, { ...at, col: 0 }, 'Insert row below')
    case 'Shift-Tab':
      return prev ? jump(prev.to) : jump(cell.from)
    case 'Enter':
      return rows[row + 1] ? jump(rows[row + 1].cells[col].to) : tableEdit(state, at, 'Insert row below')
    case 'Shift-Enter':
      return state.replaceSelection('<br>')
    case shortcuts.exit.key:
      return exitTable(state, table)
  }
  if (!selection.empty) return null
  const pos = selection.head
  switch (key) {
    case 'Home':
    case 'Mod-ArrowLeft':
      return jump(cell.from)
    case 'End':
    case 'Mod-ArrowRight':
      return jump(cell.to)
    case 'ArrowUp':
      return row ? jump(rows[row - 1].cells[col].to) : table.from === 0 ? jump(cell.from) : null
    case 'ArrowDown':
      if (rows[row + 1]) return jump(rows[row + 1].cells[col].to)
      return table.to === state.doc.length ? afterTable(table.to, true) : null
    case 'ArrowLeft': {
      if (pos > cell.from) return null
      return prev ? jump(prev.to) : leaveTable(state, table, key)
    }
    case 'ArrowRight': {
      if (pos < cell.to) return null
      return next ? jump(next.from) : leaveTable(state, table, key)
    }
    case 'Backspace':
      return pos <= deletionStart(cell) ? jump(cell.from) : null
    case 'Delete':
      return pos >= cell.to ? jump(cell.to) : null
  }
  return null
}

function rectangleKey(state: EditorState, key: string): TransactionSpec | null {
  if (clear.includes(key)) {
    if (!canEdit(state)) return null
    const cells = selectedBlock(state)
    return cells && replaceCells(state, cells)
  }
  const block = selectedRectangle(state)
  if (!block) return null
  const { table, top, bottom, left, right } = block
  const { main } = state.selection
  if (ends.includes(key)) return jump(startKeys.includes(key) ? main.from : main.to)
  if (shiftEnds.includes(key)) {
    const range = startKeys.includes(key) ? EditorSelection.range(main.to, main.from) : main
    return { selection: range, userEvent: 'select' }
  }
  if (key === shortcuts.exit.key) return canEdit(state) ? exitTable(state, table) : null
  if (!arrows.includes(key) && !['Escape', 'Enter', 'Shift-Enter', 'Tab', 'Shift-Tab'].includes(key)) return null
  if (
    (key === 'ArrowUp' || key === 'ArrowDown') &&
    top === 0 &&
    left === 0 &&
    bottom === table.rows.length - 1 &&
    right === table.separator.length - 1
  )
    return leaveTable(state, table, key)
  return { selection: { anchor: state.selection.main.to } }
}

function extend(state: EditorState, key: string, selection: SelectionRange) {
  switch (key) {
    case 'Shift-ArrowLeft':
      return extendCells(state, -1, 0, selection)
    case 'Shift-ArrowRight':
      return extendCells(state, 1, 0, selection)
    case 'Shift-ArrowUp':
      return extendCells(state, 0, -1, selection)
    case 'Shift-ArrowDown':
      return extendCells(state, 0, 1, selection)
  }
  const cell = activeCell(state)
  if (!cell) return null
  const start = startKeys.includes(key)
  const anchor = Math.max(cell.from, Math.min(cell.to, state.selection.main.anchor))
  return EditorSelection.single(anchor, start ? cell.from : cell.to)
}

// One dispatch path for a whole table, a cell rectangle, text or a caret.
// Inline arrow handling also calls this after it skips formatting markers.
export function tableKey(
  state: EditorState,
  key: string,
  selection = state.selection.main,
): TransactionSpec | null {
  const target = state.field(tableTarget, false)
  if (target?.kind === 'table') {
    if (arrows.includes(key)) return leaveTable(state, selection, key)
    if (key === 'Escape') return restoreCaret(target, selection.to)
    if (key === 'Backspace' || key === 'Delete') return deleteTable(state, selection) ?? {}
    return null
  }
  if (key === 'Mod-a') return selectAllInTable(state)
  if (target?.kind === 'after' && (ends.includes(key) || shiftEnds.includes(key))) {
    return afterTable(selection.head, target.below)
  }
  if (state.selection.ranges.length > 1 && !shiftArrows.includes(key)) return rectangleKey(state, key)
  if (shiftArrows.includes(key) || shiftEnds.includes(key)) {
    const ranges = extend(state, key, selection)
    return ranges && { selection: ranges, scrollIntoView: true, userEvent: 'select' }
  }
  if (key === 'Escape' || key === 'Mod-Backspace' || key === 'Mod-Delete') return null
  if (!arrows.includes(key) && !ends.includes(key) && !canEdit(state)) return null
  const at = tablePosition(state, selection.head)
  return at ? cellKey(state, at, selection, key) : selection.empty ? outsideKey(state, key, selection.head) : null
}

// Keymaps don't receive repeat. Holding a key must never advance an explicit
// selection to a document selection or confirm a pending deletion.
const heldKey = EditorView.domEventHandlers({
  keydown(event, view) {
    if (!event.repeat || event.isComposing) return false
    const target = view.state.field(tableTarget)
    if (!target || target.kind === 'after') return false
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') return true
    return target.kind === 'table' && (event.key === 'Backspace' || event.key === 'Delete')
  },
})

const keys = [
  'Mod-a',
  'Escape',
  ...arrows,
  ...ends,
  ...clear,
  ...shiftArrows,
  ...shiftEnds,
  'Enter',
  'Shift-Enter',
  shortcuts.exit.key,
  'Tab',
  'Shift-Tab',
]
function moveWithinCell(view: EditorView, down: boolean) {
  const { state } = view
  const { main } = state.selection
  if (!main.empty) return false
  const cell = activeCell(state)
  if (!cell || cell.from === cell.to) return false
  const here = view.coordsAtPos(main.head, down ? 1 : -1)
  const edge = down ? view.coordsAtPos(cell.to, -1) : view.coordsAtPos(cell.from, 1)
  if (!here || !edge || (down ? edge.top < here.bottom : edge.bottom > here.top)) return false
  const next = view.moveVertically(main, down)
  if (next.head === main.head || !contains(cell, next.head, next.head)) return false
  view.dispatch({ selection: next, scrollIntoView: true, userEvent: 'select' })
  return true
}

export const tableKeys = Prec.highest([
  heldKey,
  keymap.of(
    keys.map((key) => ({
      key,
      run(view) {
        if ((key === 'ArrowUp' || key === 'ArrowDown') && moveWithinCell(view, key === 'ArrowDown')) return true
        const spec = tableKey(view.state, key)
        if (!spec) return false
        view.dispatch(spec)
        return true
      },
    })),
  ),
])
