import { syntaxTree } from '@codemirror/language'
import { EditorState, Prec, RangeSet, StateField, type Range } from '@codemirror/state'
import { BlockWrapper, Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'
import { canEdit } from './helpers'
import { blockRevision } from './incremental-markdown'
import { tableClipboard } from './table-clipboard'
import { TableAdd, tableControls } from './table-controls'
import { tableChanges, tableInput } from './table-input'
import { tableKeys } from './table-keys'
import { selectedRectangle, tableMouse, tableSelection, tableTarget } from './table-selection'
import { readTable, tableHeader, tableOnLine, type Table } from './tables'

class CellBreak extends WidgetType {
  toDOM() {
    return document.createElement('br')
  }
}
class BlankCell extends WidgetType {
  constructor(readonly attrs: Record<string, string>) {
    super()
  }
  eq(other: BlankCell) {
    return Object.keys(this.attrs).every((key) => this.attrs[key] === other.attrs[key])
  }
  toDOM() {
    const span = document.createElement('span')
    for (const [key, value] of Object.entries(this.attrs)) span.setAttribute(key, value)
    span.classList.add('md-empty-cell')
    return span
  }
  ignoreEvent() {
    return false
  }
}

function selectionEdges(block: ReturnType<typeof selectedRectangle>, row: number, col: number) {
  if (!block || row < block.top || row > block.bottom || col < block.left || col > block.right) return
  return [row === block.top, col === block.right, row === block.bottom, col === block.left]
    .map((edge) => (edge ? '1px' : '0'))
    .join(' ')
}

// CodeMirror needs line-spanning replacements before it computes a viewport.
// Build the wrappers and selection marks only for visible rows.
const hidden = Decoration.replace({})
function headerRules(state: EditorState) {
  const rules: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === 'Document') return
      if (n.name === 'Table') {
        const header = tableHeader(state, n.node)
        if (header) rules.push(hidden.range(header.from, header.to))
      }
      return false
    },
  })
  return Decoration.set(rules)
}

const headers = StateField.define({
  create: headerRules,
  update(old, tr) {
    const before = syntaxTree(tr.startState),
      after = syntaxTree(tr.state)
    if (before === after) return old
    return blockRevision(before) === blockRevision(after) ? old.map(tr.changes) : headerRules(tr.state)
  },
  provide: (field) => EditorView.decorations.from(field),
})

const addColumn = Decoration.widget({ widget: new TableAdd('column'), side: -2 })
const addRow = Decoration.widget({ widget: new TableAdd('row'), side: -1 })
const cellBreak = Decoration.replace({ widget: new CellBreak() })
const unit = Decoration.mark({})

const empty = { wrappers: RangeSet.empty, inner: Decoration.none, outer: Decoration.none, atomic: Decoration.none }

function render({ state, viewport }: EditorView) {
  if (!state.field(headers).size) return empty
  const wrappers: Range<BlockWrapper>[] = []
  const cells: Range<Decoration>[] = []
  const ranges: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  const {
    doc,
    selection: { main },
  } = state
  const target = state.field(tableTarget)
  const block = selectedRectangle(state)
  const controls = canEdit(state)
  const active = controls && !block && target?.kind !== 'table'

  function hide(from: number, to: number) {
    if (to > from) ranges.push(hidden.range(from, to))
  }

  function drawRow(table: Table, i: number, showCaret: boolean) {
    const row = table.rows[i]
    const selection = block?.table.from === table.from ? block : null
    ranges.push(
      Decoration.line({
        class: i === 0 ? 'md-table-row md-table-header' : 'md-table-row',
        attributes: { role: 'row', 'aria-rowindex': String(i + 1) },
      }).range(row.from),
    )
    if (controls && i === 0) ranges.push(addColumn.range(row.from))
    if (controls && i === table.rows.length - 1) ranges.push(addRow.range(row.from))
    let pos = row.from
    for (const [col, cell] of row.cells.entries()) {
      const selected = showCaret && main.to >= cell.start && main.from <= cell.end
      const outline = selectionEdges(selection, i, col)
      const attributes: Record<string, string> = {
        class: 'md-table-cell' + (selected ? ' md-cell-active' : ''),
        'aria-selected': String(!!outline),
        style: 'text-align:' + table.separator[col].align + (outline ? ';--selection-edges:' + outline : ''),
        'data-column': String(col),
        role: i === 0 ? 'columnheader' : 'gridcell',
        'aria-colindex': String(col + 1),
      }
      if (cell.from === cell.to) attributes['aria-label'] = 'Empty'
      // A space just typed under the caret must stay on the visible side of the separator.
      const caret = selected ? main.head : cell.to
      const start = Math.max(cell.start, Math.min(cell.from, caret) - 1)
      const end = Math.min(cell.end, Math.max(cell.to, caret) + 1)
      hide(pos, start)
      if (start === end)
        ranges.push(Decoration.widget({ widget: new BlankCell(attributes), side: 1 }).range(start))
      else cells.push(Decoration.mark({ attributes }).range(start, end))
      pos = end
    }
    hide(pos, row.to)
  }

  function drawTable(table: Table) {
    const after = active && target?.kind === 'after' && main.head === table.to
    let cls = 'md-table-editable'
    if (after) cls += target.below ? ' md-table-after md-table-below' : ' md-table-after'
    if (target?.kind === 'table' && main.from === table.from && main.to === table.to) cls += ' md-table-selected'
    const wrapper = BlockWrapper.create({
      tagName: 'div',
      attributes: {
        class: cls,
        role: 'grid',
        'aria-rowcount': String(table.rows.length),
        'aria-colcount': String(table.separator.length),
        'aria-readonly': String(!controls),
        'aria-multiselectable': 'true',
      },
    })
    wrappers.push(wrapper.range(table.from, table.to))
    // The first two lines represent one header row. Skip all rows above the viewport.
    const first = Math.max(0, doc.lineAt(viewport.from).number - doc.lineAt(table.from).number - 1)
    for (let i = first; i < table.rows.length && table.rows[i].from <= viewport.to; i++) {
      drawRow(table, i, active && !after)
    }
  }

  let tableEnd = -1
  syntaxTree(state).iterate({
    ...viewport,
    enter(n) {
      const { name, from, to } = n
      if (name === 'Document') return
      if (name === 'Table') {
        const table = readTable(state, n.node)
        if (!table) return false
        tableEnd = table.to
        drawTable(table)
        return
      }
      if (from >= tableEnd) return false
      if (
        name === 'HTMLTag' &&
        /^<br\s*\/?>$/i.test(doc.sliceString(from, to)) &&
        n.node.parent?.name === 'TableCell'
      ) {
        ranges.push(cellBreak.range(from, to))
        atomic.push(unit.range(from, to))
      }
      if (name === 'Escape' && doc.sliceString(from, to) === '\\|') {
        hide(from, from + 1)
        atomic.push(unit.range(from, to))
      }
    },
  })
  // Keep syntax highlighting and remote cursors inside the cell boundary.
  return {
    wrappers: RangeSet.of(wrappers),
    inner: Decoration.set(ranges, true),
    atomic: Decoration.set(atomic, true),
    outer: Decoration.set(cells, true),
  }
}

function touchesTable(state: EditorState, wrappers: RangeSet<BlockWrapper>) {
  return state.selection.ranges.some(({ from, to }) => {
    const cursor = wrappers.iter(from)
    return cursor.value != null && cursor.from <= to
  })
}

const visibleTables = ViewPlugin.fromClass(
  class {
    grid: ReturnType<typeof render>
    constructor(view: EditorView) {
      this.grid = render(view)
    }
    update({ view, state, startState, docChanged, viewportChanged, selectionSet }: ViewUpdate) {
      if (
        docChanged ||
        viewportChanged ||
        syntaxTree(startState) !== syntaxTree(state) ||
        canEdit(startState) !== canEdit(state) ||
        (selectionSet && (touchesTable(startState, this.grid.wrappers) || touchesTable(state, this.grid.wrappers)))
      )
        this.grid = render(view)
    }
  },
  {
    decorations: (plugin) => plugin.grid.inner,
    provide: (plugin) => [
      EditorView.blockWrappers.of((view) => view.plugin(plugin)?.grid.wrappers ?? RangeSet.empty),
      EditorView.outerDecorations.of((view) => view.plugin(plugin)?.grid.outer ?? Decoration.none),
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.grid.atomic ?? Decoration.none),
    ],
  },
)

export function renderedTableAt(state: EditorState, pos: number) {
  if (!state.field(headers, false)?.size) return null
  const table = tableOnLine(state, state.doc.lineAt(pos))
  return table && pos <= table.to ? table : null
}

export const liveTables = [
  headers,
  visibleTables,
  tableControls,
  tableTarget,
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(() => false),
  tableKeys,
  tableMouse,
  tableClipboard,
  tableInput,
  EditorState.transactionFilter.of((tr) =>
    tr.docChanged && tr.startState.field(headers).size ? tableChanges(tr) : tr,
  ),
  // Filters run in reverse order. Normalize the final caret after Properties and code fences.
  Prec.highest(
    EditorState.transactionFilter.of((tr) =>
      tr.newSelection.ranges.length > 1 || tr.startState.field(headers).size ? tableSelection(tr) : tr,
    ),
  ),
]
