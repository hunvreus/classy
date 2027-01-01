import { Text, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { canEdit, isBlockedContext, isEscaped } from './helpers'
import { lineEnd } from './line-endings'
import { selectedBlock, tablePosition } from './table-selection'
import { cellAt, contains, type Cell, type TablePosition } from './tables'

type Block = Cell[][]

// Limit automatic grid creation, especially a wide paste into a tall table.
const maxAddedCells = 10_000

export function plainCellText(text: string) {
  return text.replace(/<br\s*\/?>/gi, '\n').replace(/\\\|/g, '|')
}

export function copiedCells(state: EditorState, block: Block) {
  return block
    .map((row) =>
      row
        .map((cell) => {
          const value = plainCellText(state.sliceDoc(cell.from, cell.to))
          return /["\n\t]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
        })
        .join('\t'),
    )
    .join('\n')
}

// Quoted fields can contain tabs, doubled quotes and literal newlines.
function readGrid(text: string, keepLastRow: boolean) {
  const rows: string[][] = [[]]
  const field = /(?:"((?:[^"]|"")*)"|([^\t\r\n]*))(\t|\r\n?|\n|$)/y
  let count = 0
  while (true) {
    const match = field.exec(text)
    if (!match || ++count > maxAddedCells) return null
    rows[rows.length - 1].push(match[1]?.replaceAll('""', '"') ?? match[2])
    if (!match[3]) break
    if (match[3] !== '\t') {
      if (!keepLastRow && field.lastIndex === text.length) break
      rows.push([])
    }
  }
  return rows.every((row) => row.length === rows[0].length) ? rows : null
}

// Empty outer cells need an explicit boundary in a row without outer pipes.
export function cellChange(state: EditorState, cell: Cell, value: string, appending = false) {
  const text = escapeCell(value)
  const { from, to, start, end } = cell
  const line = state.doc.lineAt(from)
  const empty = !text.trim()
  const left = empty && start === line.from ? '| ' : ''
  let right = !appending && empty && end === lineEnd(line) ? ' |' : ''
  // Grid pastes can touch many adjacent cells in one change. Protect each
  // compact divider here, before CodeMirror combines the ranges.
  if (to === end && end < lineEnd(line) && isEscaped(text)) right = ' '
  return { from, to, insert: left + text + right, anchor: from + left.length + text.length }
}

export function replaceCells(state: EditorState, block: Block, values = [['']]): TransactionSpec | null {
  if (!canEdit(state)) return null
  const changes = block.flatMap((row, i) =>
    row.map((cell, j) => cellChange(state, cell, values[i]?.[j] ?? values[0][0])),
  )
  return {
    changes,
    selection: { anchor: changes[0].anchor },
    userEvent: values.length === 1 && values[0][0] === '' ? 'delete.selection.table' : 'input.paste.table',
  }
}

function markdownRow(values: string[]) {
  return '| ' + values.map(escapeCell).join(' | ') + ' |'
}

function fillGrid(state: EditorState, at: TablePosition, values: string[][]): TransactionSpec | null {
  const { table, row, col } = at
  const width = Math.max(table.separator.length, col + values[0].length)
  const extra = width - table.separator.length
  const addedRows = Math.max(0, row + values.length - table.rows.length)
  if (extra * (table.rows.length + 1) + addedRows * width > maxAddedCells) return null

  // Only patch pasted values and new edges, preserving unrelated collaborative anchors.
  const changes: ChangeSpec[] = []
  if (extra) {
    const rule = state.doc.line(state.doc.lineAt(table.from).number + 1)
    const end = rule.text.trimEnd()
    changes.push({ from: rule.from + end.length, insert: (end.endsWith('|') ? '' : '|') + ' --- |'.repeat(extra) })
  }
  let inset = 0
  const start = extra ? 0 : row
  const stop = extra ? table.rows.length : Math.min(table.rows.length, row + values.length)
  for (let i = start; i < stop; i++) {
    const { cells, to } = table.rows[i]
    const source = values[i - row]
    if (source) {
      for (let j = 0; j < source.length && col + j < cells.length; j++) {
        const change = cellChange(state, cells[col + j], source[j], extra > 0)
        if (i === row && j === 0 && !source[j].trim()) inset = change.anchor - change.from
        changes.push(change)
      }
    }
    if (extra) {
      const tail = source?.slice(cells.length - col) ?? Array<string>(extra).fill('')
      const end = cells[cells.length - 1].end
      const from = end === to ? to : end + 1
      const pipe = end === to ? ' |' : ''
      changes.push({ from, insert: pipe + markdownRow(tail).slice(1) })
    }
  }
  if (addedRows) {
    const lines = values.slice(-addedRows).map((source) => {
      const cells = Array<string>(width).fill('')
      source.forEach((value, j) => {
        cells[col + j] = value
      })
      return markdownRow(cells)
    })
    changes.push({ from: table.to, insert: Text.of(['', ...lines]) })
  }
  const edits = state.changes(changes)
  const anchor = edits.mapPos(cellAt(at).from, -1) + inset
  return { changes: edits, selection: { anchor }, userEvent: 'input.paste.table' }
}

export function pasteGrid(
  state: EditorState,
  block: Block | null,
  text: string,
  format: 'text' | 'spreadsheet' | 'tsv' = 'text',
): TransactionSpec | null {
  const spreadsheet = format !== 'text'
  if (!canEdit(state) || (!block && !spreadsheet && !text.includes('\t'))) return null
  const values = readGrid(text, format === 'tsv')
  const { main } = state.selection
  if (block) {
    if (values?.length === 1 && values[0].length === 1)
      return replaceCells(state, block, [[spreadsheet ? values[0][0] : text]])
    if (values?.length === block.length && values[0].length === block[0].length)
      return replaceCells(state, block, values)
    // An explicit selection should never overwrite cells beyond its bounds.
    const active = block.flat()[state.selection.mainIndex]
    return replaceCells(state, [[active]], [[text]])
  }
  if (!values || (values.length === 1 && values[0].length === 1)) return null
  const at = tablePosition(state)
  if (at) {
    if (!contains(cellAt(at), main.from, main.to)) return null
    return fillGrid(state, at, values)
  }
  const line = state.doc.lineAt(main.head)
  if (!main.empty || line.text.trim() || isBlockedContext(state, main.head) || (!spreadsheet && values.length < 2))
    return null
  const lines = values.map(markdownRow)
  lines.splice(1, 0, markdownRow(values[0].map(() => '---')))
  return {
    changes: { from: line.from, to: lineEnd(line), insert: Text.of(lines) },
    selection: { anchor: line.from + 2 },
    userEvent: 'input.paste.table',
  }
}

export function inlineCellText(state: EditorState, from: number, text: string) {
  const line = state.doc.lineAt(from)
  // Retain the parity of preceding backslashes when pasting into part of a cell.
  return isEscaped(line.text, from - line.from) ? escapeCell('\\' + text).slice(1) : escapeCell(text)
}

function escapeCell(text: string) {
  // Preserve existing escapes. A literal newline would split the row.
  return text.replace(/\|/g, (_, at: number) => (isEscaped(text, at) ? '|' : '\\|')).replace(/\r\n?|\n/g, '<br>')
}

function copy(event: ClipboardEvent, view: EditorView) {
  const block = selectedBlock(view.state)
  if (!block || !event.clipboardData) return false
  const text = copiedCells(view.state, block)
  event.clipboardData.setData('text/plain', text)
  event.clipboardData.setData('text/tab-separated-values', text)
  if (event.type === 'cut' && canEdit(view.state)) view.dispatch(replaceCells(view.state, block)!)
  return true
}

export const tableClipboard = EditorView.domEventHandlers({
  copy,
  cut: copy,
  paste(event, view) {
    const data = event.clipboardData
    if (!data || data.files.length) return false
    const tsv = data.types.includes('text/tab-separated-values')
    const text = data.getData(tsv ? 'text/tab-separated-values' : 'text/plain')
    if (!text) return false
    const format = tsv ? 'tsv' : /<table[\s>]/i.test(data.getData('text/html')) ? 'spreadsheet' : 'text'
    const spec = pasteGrid(view.state, selectedBlock(view.state), text, format)
    if (!spec) return false
    view.dispatch(spec)
    return true
  },
})
