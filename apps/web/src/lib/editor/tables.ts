import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import type { EditorState, Line } from '@codemirror/state'
import { NodeWeakMap, type SyntaxNode, type Tree } from '@lezer/common'
import { lineEnd } from './line-endings'

export const emptyTable = '|  |  |\n| --- | --- |\n|  |  |'

// start..end includes padding. from..to is the value, or the insertion point in a blank cell.
export type Cell = { start: number; end: number; from: number; to: number }
type Row = { from: number; to: number; cells: Cell[] }
type RuleCell = Pick<Cell, 'start' | 'end'> & { align: 'left' | 'center' | 'right' }
export type Table = { from: number; to: number; rows: Row[]; separator: RuleCell[]; ruleEnd: number }
export type TablePosition = { table: Table; row: number; col: number }

// A top-level node can start after indentation. The view owns whole lines,
// while the cache tracks the Lezer node's position for rebasing.
type Located<T> = { at: number; value: T }
const parsedRows = new NodeWeakMap<Located<Row>>()

// Lezer omits blank TableCell nodes. Its delimiters still distinguish empty
// cells from escaped pipes, including when the outer pipes are optional.
function readRow(state: EditorState, node: SyntaxNode): Row | null {
  const entry = parsedRows.get(node)
  if (entry) {
    const cached = entry.value
    const shift = node.from - entry.at
    if (!shift) return cached
    const cells = cached.cells.map(({ start, end, from, to }) => ({
      start: start + shift,
      end: end + shift,
      from: from + shift,
      to: to + shift,
    }))
    return { from: cached.from + shift, to: cached.to + shift, cells }
  }
  const line = state.doc.lineAt(node.from)
  const to = lineEnd(line)
  if (line.to !== node.to && to !== node.to) return null
  const edges = node.getChildren('TableDelimiter').map((n) => n.from)
  if (edges[0] !== node.from) edges.unshift(line.from - 1)
  const last = line.from + line.text.trimEnd().length - 1
  if (edges.at(-1) !== last) edges.push(to)
  const cells = edges.slice(1).map((end, i) => {
    const start = edges[i] + 1
    const raw = state.doc.sliceString(start, end)
    const value = raw.trim()
    const from = start + (value ? raw.length - raw.trimStart().length : Math.floor(raw.length / 2))
    return { start, end, from, to: from + value.length }
  })
  const row = { from: line.from, to, cells }
  parsedRows.set(node, { at: node.from, value: row })
  return row
}

function parseTable(state: EditorState, node: SyntaxNode): Table | null {
  const header = node.getChild('TableHeader'),
    rule = node.getChild('TableDelimiter')
  if (!header || !rule) return null
  const raw = state.sliceDoc(rule.from, rule.to).trimEnd()
  let start = rule.from + Number(raw.startsWith('|'))
  const separator: RuleCell[] = []
  for (const part of raw.replace(/^\||\|$/g, '').split('|')) {
    const value = part.trim()
    if (!/^:?-+:?$/.test(value)) return null
    const end = start + part.length
    const align = !value.endsWith(':') ? 'left' : value.startsWith(':') ? 'center' : 'right'
    separator.push({ start, end, align })
    start = end + 1
  }
  const rows: Row[] = []
  for (const n of [header, ...node.getChildren('TableRow')]) {
    const row = readRow(state, n)
    if (!row || row.cells.length !== separator.length) return null
    rows.push(row)
  }
  const to = node.to - Number(state.sliceDoc(node.to - 1, node.to) === '\r')
  return { from: rows[0].from, to, rows, separator, ruleEnd: state.doc.lineAt(rule.to).to }
}

// The renderer, commands and pointer handlers share the same immutable model.
// Lezer can reuse a node at a new offset after an edit above the table.
const tables = new NodeWeakMap<Located<Table | null>>()

export function readTable(state: EditorState, node: SyntaxNode) {
  if (node.parent?.name !== 'Document') return null
  const cached = tables.get(node)
  if (cached?.at === node.from) return cached.value
  const table = parseTable(state, node)
  tables.set(node, { at: node.from, value: table })
  return table
}

// Only the header affects the layout of off-screen rows. Rebase its two
// offsets without rebuilding all cell positions in a shifted table.
export function tableHeader(state: EditorState, node: SyntaxNode) {
  const cached = tables.get(node)
  const table = cached ? cached.value : readTable(state, node)
  if (!table) return null
  const shift = cached ? node.from - cached.at : 0
  return { from: table.rows[0].to + shift, to: table.ruleEnd + shift }
}

// Properties wrap the Markdown body in its own Document. Resolve the first
// non-whitespace character inside that tree, including an indented header.
export function tableNode(tree: Tree, line: Line) {
  const offset = line.text.search(/\S/)
  if (offset < 0) return null
  let node: SyntaxNode | null = tree.resolve(line.from + offset, 1)
  while (node && node.name !== 'Table') node = node.parent
  return node?.parent?.name === 'Document' ? node : null
}

export function tableOnLine(state: EditorState, line: Line, tree = syntaxTree(state)) {
  const node = tableNode(tree, line)
  return node && readTable(state, node)
}

export function positionAt(state: EditorState, pos: number): TablePosition | null {
  const line = state.doc.lineAt(pos)
  const table = tableOnLine(state, line)
  return table && positionOnLine(state, table, line, pos)
}

export function positionOnLine(state: EditorState, table: Table, line: Line, pos: number) {
  // The Markdown separator occupies line 1 and has no editable row.
  const offset = line.number - state.doc.lineAt(table.from).number
  const row = offset === 0 ? 0 : offset - 1
  if (table.rows[row]?.from !== line.from) return null
  const cells = table.rows[row].cells
  const col = cells.findIndex((c) => pos <= c.end)
  return { table, row, col: col < 0 ? cells.length - 1 : col }
}

export function cellAt({ table, row, col }: TablePosition) {
  return table.rows[row].cells[col]
}

export function contains(cell: Cell, from: number, to: number) {
  return from >= cell.start && to <= cell.end
}

// A space typed beside a value becomes padding in the next parse. Keep
// additional leading spaces within reach of Backspace, past the usual gutter.
export function deletionStart(cell: Cell) {
  return cell.from === cell.to ? cell.from : Math.min(cell.from, cell.start + 1)
}

export function firstTableCell(state: EditorState, header: Line) {
  if (!header.text.includes('|') || header.number === state.doc.lines) return null
  // CodeMirror can yield before parsing the delimiter when the editor first opens.
  const delimiter = state.doc.line(header.number + 1)
  const tree = syntaxTreeAvailable(state, delimiter.to)
    ? syntaxTree(state)
    : (ensureSyntaxTree(state, delimiter.to, 20) ?? syntaxTree(state))
  const table = tableOnLine(state, header, tree)
  return table?.from === header.from ? table.rows[0].cells[0].from : null
}
