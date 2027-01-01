import {
  EditorSelection,
  findClusterBreak,
  StateField,
  Transaction,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { canEdit } from './helpers'
import { cellAt, contains, positionAt, positionOnLine, tableOnLine, type TablePosition } from './tables'

type Address = Pick<TablePosition, 'row' | 'col'>
export type SelectedTable = { kind: 'table'; caret: number; byBackspace: boolean; restoreBelow: boolean }
type Target = SelectedTable | { kind: 'cell' } | { kind: 'after'; below: boolean }

// CodeMirror owns offsets and ranges. Remember only what can't be inferred:
// an explicit Select All step, a pending delete, or which side of an unpiped
// final cell the caret occupies. Rectangles are always derived from ranges.
export const tableTarget = StateField.define<Target | null>({
  create: () => null,
  update(old, tr) {
    if (!tr.selection && !tr.docChanged) return old
    if (tr.isUserEvent('select.afterTable') || (!tr.selection && old?.kind === 'after')) {
      // A peer can replace the entire grid with prose while the caret is below it.
      const { head } = tr.newSelection.main
      if (tr.docChanged && tableOnLine(tr.state, tr.newDoc.lineAt(head))?.to !== head) return null
      return tr.selection ? { kind: 'after', below: tr.isUserEvent('select.afterTable.below') } : old
    }
    if (tr.docChanged || !tr.selection) return null
    if (tr.isUserEvent('select.table'))
      return {
        kind: 'table',
        caret: tr.startState.selection.main.head,
        byBackspace: tr.isUserEvent('select.table.below'),
        restoreBelow: old?.kind === 'after' && old.below,
      }
    if (tr.isUserEvent('select.cell')) return { kind: 'cell' }
    if (tr.isUserEvent('select.pointer') && tr.selection.ranges.length === 1 && !tr.selection.main.empty) {
      const { from, to } = tr.selection.main
      const at = positionAt(tr.startState, from)
      if (at && from === cellAt(at).from && to === cellAt(at).to) return { kind: 'cell' }
    }
    // A click inside a cell has association zero, even at the end of the note.
    const { empty, head, assoc } = tr.selection.main
    if (tr.isUserEvent('select.pointer') && empty && assoc && head === tr.newDoc.length) {
      const table = tableOnLine(tr.startState, tr.newDoc.lineAt(head))
      if (table?.to === head) return { kind: 'after', below: false }
    }
    return null
  },
})

export function afterPosition(state: EditorState) {
  return state.field(tableTarget, false)?.kind === 'after' ? state.selection.main.head : undefined
}

export function tablePosition(state: EditorState, pos = state.selection.main.head) {
  const at = positionAt(state, pos)
  return at && pos === at.table.to && pos === afterPosition(state) ? null : at
}

export function activeCell(state: EditorState, { from, to }: { from: number; to: number } = state.selection.main) {
  if (state.selection.ranges.length !== 1 || state.field(tableTarget, false)?.kind === 'table') return null
  const at = tablePosition(state, from)
  if (!at) return null
  const cell = cellAt(at)
  return contains(cell, from, to) ? cell : null
}

export function cursor(anchor: number, assoc: number) {
  return EditorSelection.create([EditorSelection.cursor(anchor, assoc)])
}

export function jump(anchor: number, assoc = 0): TransactionSpec {
  return { selection: cursor(anchor, assoc), scrollIntoView: true, userEvent: 'select' }
}

export function afterTable(anchor: number, below = false): TransactionSpec {
  // A click inside the last unpiped cell can land at this exact offset.
  const selection = cursor(anchor, 1)
  return below
    ? {
        selection,
        effects: EditorView.scrollIntoView(anchor, { yMargin: 48 }),
        userEvent: 'select.afterTable.below',
      }
    : { selection, scrollIntoView: true, userEvent: 'select.afterTable' }
}

export function selectTable(from: number, to: number, origin: 'below' | 'cell', editable = true): TransactionSpec {
  return {
    selection: { anchor: from, head: to },
    effects: EditorView.announce.of(
      editable
        ? 'Table selected. Press Backspace or Delete to remove it, or Escape to cancel.'
        : 'Table selected. Press Escape to cancel.',
    ),
    userEvent: 'select.table.' + origin,
  }
}

export function restoreCaret(target: SelectedTable, end: number, at = target.caret) {
  return target.byBackspace && target.caret === end ? afterTable(at, target.restoreBelow) : jump(at)
}

export function selectAllInTable(state: EditorState): TransactionSpec | null {
  const target = state.field(tableTarget)
  if (target?.kind === 'table') return null
  const { main, ranges } = state.selection
  const line = state.doc.lineAt(ranges[0].from)
  const table = tableOnLine(state, line)
  if (!table || (target?.kind === 'after' && main.head === table.to)) return null
  // A triple-click includes the line ending, even on the last row.
  const rowSelection = main.from === line.from && main.to === line.to + 1
  if (ranges.at(-1)!.to > table.to && !rowSelection) return null

  if (ranges.length === 1 && target?.kind !== 'cell') {
    // At a hidden outer pipe, select the nearest visible cell.
    const at = positionAt(state, main.head)
    const cell = at ? cellAt(at) : table.rows[0].cells[0]
    if (main.empty || contains(cell, main.from, main.to))
      return {
        selection: { anchor: cell.from, head: cell.to },
        scrollIntoView: true,
        userEvent: 'select.cell',
      }
  }
  return selectTable(table.from, table.to, 'cell', canEdit(state))
}

// Each cell owns a range, including a cursor for an empty value. No range
// includes the separating pipes, header rule or surrounding whitespace.
export function selectCells(start: TablePosition, end: Address) {
  const ranges = []
  let main = 0
  for (let r = Math.min(start.row, end.row); r <= Math.max(start.row, end.row); r++) {
    for (let c = Math.min(start.col, end.col); c <= Math.max(start.col, end.col); c++) {
      if (r === end.row && c === end.col) main = ranges.length
      const cell = start.table.rows[r].cells[c]
      ranges.push(EditorSelection.range(cell.from, cell.to))
    }
  }
  return EditorSelection.create(ranges, main)
}

export function selectAxis(at: TablePosition, axis: 'row' | 'column') {
  return axis === 'row'
    ? selectCells({ ...at, col: 0 }, { row: at.row, col: at.table.separator.length - 1 })
    : selectCells({ ...at, row: 0 }, { row: at.table.rows.length - 1, col: at.col })
}

export function selectedRectangle(state: EditorState) {
  const { ranges } = state.selection
  if (ranges.length < 2) return null
  const first = tablePosition(state, ranges[0].from)
  const last = tablePosition(state, ranges[ranges.length - 1].from)
  if (!first || !last || first.table.from !== last.table.from) return null
  const width = last.col - first.col + 1
  if (width < 1 || ranges.length !== width * (last.row - first.row + 1)) return null
  for (let i = 0; i < ranges.length; i++) {
    const row = first.table.rows[first.row + Math.floor(i / width)]
    const cell = row.cells[first.col + (i % width)]
    if (cell.from !== ranges[i].from || cell.to !== ranges[i].to) return null
  }
  return { table: first.table, top: first.row, bottom: last.row, left: first.col, right: last.col }
}

// Rendering and navigation only need the bounds. Materialize cells for
// clipboard operations and edits, where every selected value is needed.
export function selectedBlock(state: EditorState) {
  const block = selectedRectangle(state)
  if (!block) return null
  const { table, top, bottom, left, right } = block
  return table.rows.slice(top, bottom + 1).map((row) => row.cells.slice(left, right + 1))
}

// The main range is the moving corner, including after a mouse drag.
// Recover the opposite corner so reversing direction shrinks the rectangle.
function tableAnchor(state: EditorState) {
  const { main, mainIndex, ranges } = state.selection
  if (ranges.length === 1) return main.anchor
  if (!selectedRectangle(state)) return null
  return ranges[ranges.length - 1 - mainIndex].from
}

export function extendCells(state: EditorState, dx: number, dy: number, main = state.selection.main) {
  const at = tablePosition(state, main.head)
  if (!at) return null
  const { table, row, col } = at
  const cell = table.rows[row].cells[col]
  let anchor = at
  if (state.selection.ranges.length > 1) {
    const pos = tableAnchor(state)
    if (pos === null) return null
    anchor = tablePosition(state, pos)!
  } else {
    if (!contains(cell, main.from, main.to)) return null
    // Keep normal character selection until the caret reaches the cell edge.
    const full = main.from === cell.from && main.to === cell.to
    if (!full && ((dx < 0 && main.head > cell.from) || (dx > 0 && main.head < cell.to))) return null
  }
  const end = { row: row + dy, col: col + dx }
  if (!table.rows[end.row]?.cells[end.col]) return state.selection
  return selectCells(anchor, end)
}

export function pointedCell(view: EditorView, target: EventTarget | null) {
  if (!(target instanceof Element)) return null
  const element = target.closest<HTMLElement>('.md-table-cell')
  if (!element || !view.contentDOM.contains(element)) return null
  const at = positionAt(view.state, view.posAtDOM(element))
  const col = Number(element.dataset.column)
  return at && at.table.rows[at.row].cells[col] ? { ...at, col } : null
}

function cellOffset(at: TablePosition, pos: number) {
  const cell = cellAt(at)
  return Math.max(cell.from, Math.min(cell.to, pos))
}

// Disarm a selected table on peer changes. CodeMirror normally maps a
// caret to the left of inserted text. An outside caret must follow edits
// extending the last cell, even when there is no closing pipe.
function mapTableTarget(tr: Transaction) {
  if (tr.selection || tr.annotation(Transaction.userEvent)) return tr
  const target = tr.startState.field(tableTarget)
  if (!target || target.kind === 'cell') return tr
  const { main } = tr.startState.selection
  const after = target.kind === 'after'
  const outside = after || (target.byBackspace && target.caret === main.to)
  const mapped = tr.changes.mapPos(after ? main.head : target.caret, outside ? 1 : -1)
  if (after && mapped === tr.newSelection.main.head) return tr
  const { selection, userEvent } = after ? afterTable(mapped, target.below) : restoreCaret(target, main.to, mapped)
  return [tr, { selection, userEvent, sequential: true }]
}

// Native Shift+word and Shift+line commands can select hidden syntax.
// Extend text within one value. From prose, stop at the near edge first,
// then cross the grid as a single block on the next movement.
function extendText(tr: Transaction) {
  const state = tr.startState
  const { main } = state.selection
  const { anchor, head, from, to } = tr.newSelection.main
  if (main.anchor !== anchor || (anchor === 0 && head === state.doc.length)) return tr
  const target = state.field(tableTarget)
  if (target?.kind === 'table' && head >= main.from && head < main.to) return restoreCaret(target, main.to)
  const cell = activeCell(state)
  if (cell) {
    if (contains(cell, from, to)) return tr
    return [tr, { selection: { anchor, head: head < anchor ? cell.from : cell.to }, sequential: true }]
  }
  const table = tableOnLine(state, state.doc.lineAt(head))
  if (!table || head > table.to) return tr
  // No trailing line exists. Select the last visible value instead of
  // putting the entire table at risk on a single Shift+Left.
  if (target?.kind === 'after' && anchor === table.to) {
    const last = table.rows.at(-1)!.cells.at(-1)!
    return { selection: { anchor: last.to, head: last.from }, userEvent: 'select.cell', scrollIntoView: true }
  }
  if (anchor > table.from && anchor < table.to) return tr
  const edge = main.head < table.from || main.head === table.to ? table.from : table.to
  if (edge === head) return tr
  return [tr, { selection: { anchor, head: edge }, sequential: true }]
}

// Run after fences and Properties have skipped their hidden lines. Vertical
// cursor motion carries a horizontal goal, even through a wrapped paragraph.
export function tableSelection(tr: Transaction) {
  // Independent secondary carets are invisible in Visual. Retain only a true rectangle.
  if (tr.newSelection.ranges.length > 1 && !selectedRectangle(tr.state))
    return [tr, { selection: tr.newSelection.asSingle(), sequential: true }]
  if (tr.docChanged) return mapTableTarget(tr)
  if (tr.selection?.ranges.length !== 1 || tr.annotation(Transaction.userEvent) !== 'select') return tr
  if (!tr.selection.main.empty) return extendText(tr)
  const state = tr.startState
  const { head, assoc, goalColumn } = tr.selection.main
  // Native line and word motion can land on a hidden pipe in any row.
  const line = state.doc.lineAt(head)
  const table = tableOnLine(state, line)
  if (!table) return tr
  const at = positionOnLine(state, table, line, head)
  if (at && goalColumn === undefined && contains(cellAt(at), head, head)) return tr
  // A jump to the hidden rule belongs to the header. Left from below a
  // header-only grid instead enters the last value, just like a body row.
  const anchor = at
    ? cellOffset(at, head)
    : head === table.to
      ? table.rows[0].cells.at(-1)!.to
      : table.rows[0].cells[0].from
  if (anchor === head && assoc <= 0) return tr
  const selection = EditorSelection.create([EditorSelection.cursor(anchor, 0, undefined, goalColumn)])
  return [tr, { selection, sequential: true }]
}

export const tableMouse = EditorView.mouseSelectionStyle.of((view, event) => {
  if (
    event.button !== 0 ||
    event.detail < 1 ||
    (!event.shiftKey && (event.ctrlKey || event.metaKey)) ||
    (event.target instanceof Element && event.target.closest('button'))
  )
    return null
  const down = pointedCell(view, event.target)
  if (!down) return null
  const pos = (e: MouseEvent) => view.posAndSideAtCoords({ x: e.clientX, y: e.clientY }, false)
  const origin = event.shiftKey ? tableAnchor(view.state) : null
  if (event.shiftKey && origin === null) return null
  const start = origin === null ? down : tablePosition(view.state, origin)
  if (!start || start.table.from !== down.table.from) return null
  const doc = view.state.doc
  // The default triple-click selects a Markdown line including its newline.
  // Keep every click count inside the same cell boundaries as a drag.
  function range(at: TablePosition, e: MouseEvent) {
    const cell = cellAt(at)
    if (event.detail >= 3 || cell.from === cell.to) return cell
    const { pos: point, assoc } = pos(e)
    const offset = cellOffset(at, point)
    if (event.detail === 1 || event.shiftKey) return { from: offset, to: offset }
    const value = doc.sliceString(cell.from, cell.to)
    const left = offset === cell.to || (offset > cell.from && assoc < 0)
    const from = left ? cell.from + findClusterBreak(value, offset - cell.from, false) : offset
    const word = view.state.wordAt(from)
    if (word && word.to > from) return { from: cellOffset(at, word.from), to: cellOffset(at, word.to) }
    return { from, to: cell.from + findClusterBreak(value, from - cell.from) }
  }
  const initial = origin === null ? range(start, event) : EditorSelection.cursor(cellOffset(start, origin))
  let last = EditorSelection.single(initial.from, initial.to)
  return {
    update() {},
    get(e) {
      if (view.state.doc !== doc) return view.state.selection
      const target = view.contentDOM.ownerDocument.elementFromPoint(e.clientX, e.clientY)
      const end = pointedCell(view, target)
      // Crossing a grid line or dragging past the edge must never expand
      // the selection into an unrelated paragraph or another table.
      if (!end || end.table.from !== start.table.from) return last
      if (start.row === end.row && start.col === end.col) {
        const current = e === event && !event.shiftKey ? initial : range(end, e)
        last = current.from < initial.from
          ? EditorSelection.single(initial.to, current.from)
          : EditorSelection.single(initial.from, current.to)
      } else last = selectCells(start, end)
      return last
    },
  }
})
