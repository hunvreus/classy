import { syntaxTree } from '@codemirror/language'
import { Text, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state'
import { canEdit, frontmatterNode, isEscaped } from './helpers'
import { lineEnd } from './line-endings'
import type { Cell, Table, TablePosition } from './tables'

type ReorderAction = 'Move row up' | 'Move row down' | 'Sort ascending' | 'Sort descending'

type ColumnAction =
  | 'Insert column left'
  | 'Insert column right'
  | 'Delete column'
  | 'Move column left'
  | 'Move column right'
  | 'Align left'
  | 'Align center'
  | 'Align right'

export type TableAction =
  'Delete table' | 'Insert row above' | 'Insert row below' | 'Delete row' | ReorderAction | ColumnAction

export function allowed({ table, row, col }: TablePosition, action: TableAction) {
  switch (action) {
    case 'Insert row above':
    case 'Delete row':
      return row > 0
    case 'Move row up':
      return row > 1
    case 'Move row down':
      return row > 0 && row < table.rows.length - 1
    case 'Move column left':
      return col > 0
    case 'Move column right':
      return col < table.separator.length - 1
    case 'Delete column':
      return table.separator.length > 1
    case 'Sort ascending':
    case 'Sort descending':
      return table.rows.length > 2
    default:
      return true
  }
}

export function deleteTable(state: EditorState, table: Pick<Table, 'from' | 'to'>): TransactionSpec | null {
  if (!canEdit(state)) return null
  const { doc } = state
  const first = doc.lineAt(table.from).number
  const last = doc.lineAt(table.to).number
  const before = first > 1 ? doc.line(first - 1) : null
  const after = last < doc.lines ? doc.line(last + 1) : null
  // Leave a paragraph break between neighboring blocks and preserve extra blank lines.
  let from = before && !before.text.trim() ? before.from : table.from
  let to = after && !after.text.trim() ? lineEnd(after) : table.to
  if (from === 0 && to < doc.length) to = doc.lineAt(to).to + 1
  if (!after && from > 0) {
    // The line break after Properties belongs to the closing fence.
    const previous = doc.line(doc.lineAt(from).number - 1)
    if (previous.from >= (frontmatterNode(syntaxTree(state))?.to ?? 0)) from = lineEnd(previous)
  }
  return {
    changes: { from, to },
    selection: { anchor: from },
    scrollIntoView: true,
    userEvent: 'input.format.table',
  }
}

function insertRow({ table, row, col }: TablePosition, below: boolean) {
  const next = table.rows[below ? row + 1 : row]
  const blank = '|' + '  |'.repeat(table.separator.length)
  const from = next?.from ?? table.to
  const insert = Text.of(next ? [blank, ''] : ['', blank])
  return { changes: { from, insert }, selection: { anchor: from + (next ? 2 : 3) + 3 * col } }
}

function deleteRow(state: EditorState, { table, row, col }: TablePosition) {
  const { rows } = table
  const next = rows[row + 1]
  const from = next ? rows[row].from : lineEnd(state.doc.lineAt(rows[row].from - 1))
  const to = next ? next.from : rows[row].to
  const changes = state.changes({ from, to })
  const cell = (next ?? rows[row - 1]).cells[col]
  return { changes, selection: { anchor: changes.mapPos(cell.to) } }
}

function reorderRows(state: EditorState, { table, row, col }: TablePosition, action: ReorderAction) {
  const { rows } = table
  const order = rows.slice(1)
  const current = rows[row]
  if (action === 'Move row up' || action === 'Move row down') {
    order.splice(row - 1, 1)
    order.splice(action === 'Move row up' ? row - 2 : row, 0, current)
  } else {
    const direction = action === 'Sort ascending' ? 1 : -1
    const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    const values = new Map(order.map((r) => [r, state.sliceDoc(r.cells[col].from, r.cells[col].to)]))
    order.sort((a, b) => direction * byName.compare(values.get(a)!, values.get(b)!))
  }
  const changes = state.changes(
    order.flatMap((source, i) => {
      const target = rows[i + 1]
      if (source === target) return []
      return [{ from: target.from, to: target.to, insert: state.doc.slice(source.from, source.to) }]
    }),
  )
  const destination = row ? rows[order.indexOf(current) + 1] : current
  const anchor = changes.mapPos(destination.from) + current.cells[col].to - current.from
  return { changes, selection: { anchor } }
}

type Span = Pick<Cell, 'start' | 'end'>

// Replace the dividers enclosing just the affected columns. The untouched
// values on both sides keep their original Y.Text positions, even on a move.
function columnChange(state: EditorState, cells: Span[], index: number, remove: number, values: string[]) {
  const line = state.doc.lineAt(cells[0].start)
  const first = cells[0].start
  const last = cells[cells.length - 1].end
  const from = cells[index - 1]?.end ?? (line.text[first - line.from - 1] === '|' ? first - 1 : first)
  const to = cells[index + remove]?.start ?? (line.text[last - line.from] === '|' ? last + 1 : last)
  // A formerly unpiped last cell may now be followed by a divider.
  const prefix = isEscaped(line.text, from - line.from) ? ' |' : '|'
  const insert = prefix + values.map((value) => value + (isEscaped(value) ? ' |' : '|')).join('')
  return { from, to, insert }
}

function editColumns(state: EditorState, { table, row, col }: TablePosition, action: ColumnAction) {
  const rule = table.separator
  const current = table.rows[row].cells

  function select(patches: ChangeSpec, pos: number, offset = 0) {
    const changes = state.changes(patches)
    return { changes, selection: { anchor: changes.mapPos(pos) + offset } }
  }

  if (action === 'Align left' || action === 'Align center' || action === 'Align right') {
    const value = action === 'Align left' ? ' :--- ' : action === 'Align center' ? ' :---: ' : ' ---: '
    return select(columnChange(state, rule, col, 1, [value]), current[col].to)
  }

  const lines = [rule, ...table.rows.map((r) => r.cells)]
  switch (action) {
    case 'Delete column': {
      const patches = lines.map((cells) => columnChange(state, cells, col, 1, []))
      // A lone opening pipe doesn't distinguish a one-column rule from prose.
      if (col === 0 && rule.length === 2) {
        for (const cells of lines) {
          const end = cells[1].end
          const line = state.doc.lineAt(end)
          if (line.text[end - line.from] !== '|') {
            const insert = isEscaped(line.text, end - line.from) ? ' |' : '|'
            patches.push({ from: end, to: end, insert })
          }
        }
      }
      return select(patches, (current[col + 1] ?? current[col - 1]).to)
    }
    case 'Insert column left':
    case 'Insert column right': {
      const index = action === 'Insert column left' ? col : col + 1
      const patches = lines.map((cells) => columnChange(state, cells, index, 0, [cells === rule ? ' --- ' : '  ']))
      const active = patches[row + 1]
      // Place the caret between the two spaces of the new cell.
      return select(patches, active.from, active.insert.length - 2)
    }
    case 'Move column left':
    case 'Move column right': {
      const left = action === 'Move column left' ? col - 1 : col
      const patches = lines.map((cells) => {
        const values = [cells[left + 1], cells[left]].map((c) => state.sliceDoc(c.start, c.end))
        return columnChange(state, cells, left, 2, values)
      })
      const active = patches[row + 1]
      const value = current[col]
      // Keep the caret at the end of the moved value, before its right padding.
      const offset =
        action === 'Move column left'
          ? 1 + value.to - value.start
          : active.insert.length - 1 - (value.end - value.to)
      return select(patches, active.from, offset)
    }
  }
}

export function tableEdit(state: EditorState, at: TablePosition, action: TableAction): TransactionSpec | null {
  if (!canEdit(state) || !allowed(at, action)) return null
  const edit = { scrollIntoView: true, userEvent: 'input.table' }
  switch (action) {
    case 'Delete table':
      return deleteTable(state, at.table)
    case 'Insert row above':
    case 'Insert row below':
      return { ...edit, ...insertRow(at, action === 'Insert row below') }
    case 'Delete row':
      return { ...edit, ...deleteRow(state, at) }
    case 'Move row up':
    case 'Move row down':
    case 'Sort ascending':
    case 'Sort descending':
      return { ...edit, ...reorderRows(state, at, action) }
    default:
      return { ...edit, ...editColumns(state, at, action) }
  }
}
