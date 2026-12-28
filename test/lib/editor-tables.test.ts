import { copiedCells, pasteGrid, replaceCells } from '@/lib/editor/table-clipboard'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { extendCells, selectAxis, selectCells, selectedBlock } from '@/lib/editor/table-selection'
import { emptyTable, pasteInTable, tableEdit, tableKey, tablePosition, type TableAction } from '@/lib/editor/tables'

const grid = '| Task | Owner | State |\n| --- | :---: | ---: |\n| Docs | **Alex** | Draft |\n| App |  | Ready |'

function session(doc: string, anchor = 2, readOnly = false) {
  const state = EditorState.create({
    doc, selection: { anchor },
    extensions: [markdownEditor, livePreview(), EditorState.readOnly.of(readOnly)],
  })
  // A headless state has no EditorView to finish an interrupted initial parse.
  const tree = ensureSyntaxTree(state, state.doc.length, 1000)
  if (!tree) throw new Error('Table fixture did not finish parsing')
  return syntaxTree(state) === tree ? state : state.update({}).state
}

function edit(state: EditorState, action: TableAction) {
  return state.update(tableEdit(state, tablePosition(state)!, action)!).state
}

describe('Visual tables', () => {
  it.each(['row', 'column'] as const)('selects a %s without any delimiters', axis => {
    const state = session(grid, grid.indexOf('Alex'))
    const selected = state.update({ selection: selectAxis(tablePosition(state)!, axis) }).state
    const block = selectedBlock(selected)!
    expect(copiedCells(selected, block)).toBe(axis === 'row' ? 'Docs\t**Alex**\tDraft' : 'Owner\n**Alex**\n')
    const cleared = selected.update(replaceCells(selected, block)!).state
    expect(cleared.sliceDoc()).toBe(grid.replace(axis === 'row' ? /Docs|\*\*Alex\*\*|Draft/g : /Owner|\*\*Alex\*\*/g, ''))
    expect(tablePosition(cleared)?.table.rows).toHaveLength(3)
  })

  it.each(['\n', '\r\n'])('preserves line endings, alignment and escapes with %j', eol => {
    const doc = grid.replaceAll('\n', eol)
    const state = session(doc, doc.indexOf('Alex'))
    const selected = state.update({ selection: selectCells(tablePosition(state)!, { row: 2, col: 2 }) }).state
    const pasted = selected.update(pasteGrid(selected, selectedBlock(selected)!, 'A|B\tSoon\r\nC\tLater')!).state
    expect(pasted.sliceDoc()).toBe(doc.replace('**Alex** | Draft', 'A\\|B | Soon').replace('  | Ready', ' C | Later'))
    const added = edit(state, 'Insert column right')
    expect(tablePosition(added)).toMatchObject({ row: 1, col: 2 })
    expect(edit(added, 'Delete column').sliceDoc()).toBe(doc)
    expect(edit(state, 'Move column left').sliceDoc()).toContain('| Owner | Task | State |' + eol + '| :---: | --- | ---: |')
  })

  it('extends and shrinks from the same corner, including empty cells and the header', () => {
    let state = session(grid, grid.indexOf('Ready'))
    const move = (x: number, y: number) => {
      state = state.update({ selection: extendCells(state, x, y)! }).state
      return state.selection.ranges.length
    }
    expect(move(-1, 0)).toBe(2)
    expect(move(0, -1)).toBe(4)
    expect(move(0, -1)).toBe(6)
    expect(move(0, -1)).toBe(6)
    expect(copiedCells(state, selectedBlock(state)!)).toBe('Owner\tState\n**Alex**\tDraft\n\tReady')
    expect(move(1, 0)).toBe(3)
    expect(move(0, 1)).toBe(2)
    expect(move(0, 1)).toBe(1)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('Ready')
  })

  it.each(['A', 'B', 'x', 'y'])('keeps an outer cell after deleting %s without outside pipes', value => {
    const doc = 'A | B\n--- | ---\nx | y'
    const from = doc.indexOf(value)
    const state = session(doc, from + 1)
    const cleared = state.update({ changes: { from, to: from + 1 }, userEvent: 'delete.backward' }).state
    const at = tablePosition(cleared)!
    expect(at.table.rows).toHaveLength(2)
    expect(at.table.rows[at.row].cells[at.col].from).toBe(at.table.rows[at.row].cells[at.col].to)
    const typed = cleared.update(cleared.replaceSelection('new')).state
    expect(tablePosition(typed)).toMatchObject({ row: at.row, col: at.col })
    expect(typed.sliceDoc()).toContain('new')
  })

  it.each(['\n', '\r\n'])('protects the last separator before a table with %j', eol => {
    const table = grid.replaceAll('\n', eol)
    const above = 'Text' + eol
    const doc = above + eol + table
    for (const [pos, key, target] of [
      [4, 'Delete', doc.indexOf('Task')],
      [above.length, 'Delete', doc.indexOf('Task')],
      [above.length, 'Backspace', 4],
      [above.length + eol.length - 1, 'Backspace', 4],
    ] as const) {
      const state = session(doc, pos)
      const next = state.update(tableKey(state, key)!).state
      expect(next.sliceDoc()).toBe(doc)
      expect(next.selection.main.head).toBe(target)
    }
    const extra = session(above + eol + eol + table, above.length + eol.length)
    expect(extra.update(tableKey(extra, 'Delete')!).state.sliceDoc()).toBe(doc)
    expect(tableKey(session(doc, 3), 'Delete')).toBeNull()
    expect(tableKey(session(above + eol + 'Paragraph', 4), 'Delete')).toBeNull()
  })

  it('protects a table beyond the initial parse range', () => {
    const above = 'x'.repeat(5000) + '\n\n'
    const state = session(above + grid, above.length - 1)
    const change = tableKey(state, 'Delete')
    expect(change).not.toBeNull()
    expect(state.update(change!).state.selection.main.head).toBe(above.length + grid.indexOf('Task'))
  })

  it('keeps boundaries intact when typing, pasting and navigating blank cells', () => {
    const state = session(emptyTable)
    expect(pasteInTable('a|b\nc', state)).toBe('a\\|b<br>c')
    for (const key of ['Backspace', 'Delete', 'Shift-Tab']) {
      expect(state.update(tableKey(state, key)!).state.sliceDoc()).toBe(emptyTable)
    }
    const next = state.update(tableKey(state, 'Tab')!).state
    expect(tablePosition(next)).toMatchObject({ row: 0, col: 1 })
    expect(next.update(tableKey(next, 'Shift-Enter')!).state.sliceDoc()).toContain('| <br> |')
  })

  it.each(['\n', '\r\n'])('separates typing below the grid with %j in the same edit', eol => {
    const table = grid.replaceAll('\n', eol)
    const doc = table + eol + eol + 'Next'
    const state = session(doc, table.length + eol.length)
    const next = state.update(state.replaceSelection('x'), { userEvent: 'input.type' }).state
    expect(next.sliceDoc()).toBe(table + eol + eol + 'x' + eol + 'Next')
    expect(next.selection.main.head).toBe(next.sliceDoc().indexOf('x' + eol + 'Next') + 1)
    expect(tablePosition(next, 2)?.table.rows).toHaveLength(3)
  })

  it('only adds a separator for local input on the first blank line below a table', () => {
    for (const [before, event, value] of [
      [grid + '\n\n', 'input.type', 'x'],
      [grid + '\n', 'input.type', '\n'],
      [grid + '\n', 'remote', 'x'],
      ['~~~\n' + grid + '\n', 'input.type', 'x'],
    ]) {
      const state = session(before, before.length)
      expect(state.update(state.replaceSelection(value), { userEvent: event }).state.sliceDoc()).toBe(before + value)
    }
  })

  it('leaves locked notes, code and malformed rows untouched', () => {
    const locked = session(grid, 2, true)
    expect(tableEdit(locked, tablePosition(locked)!, 'Delete column')).toBeNull()
    expect(tableKey(locked, 'Enter')).toBeNull()
    for (const doc of ['~~~\n' + grid + '\n~~~', grid + '\n| missing |']) {
      expect(tablePosition(session(doc, doc.indexOf('Task')))).toBeNull()
    }
  })
})

describe('spreadsheet paste', () => {
  it.each(['\n', '\r\n'])('expands both axes from the active cell with %j', eol => {
    const doc = grid.replaceAll('\n', eol)
    const state = session(doc, doc.indexOf('Ready'))
    const next = state.update(pasteGrid(state, null, '1\t2\r\n3\t4\r\n')!).state
    expect(next.sliceDoc()).toBe([
      '| Task | Owner | State |  |', '| --- | :---: | ---: | --- |',
      '| Docs | **Alex** | Draft |  |', '| App |  | 1 | 2 |', '|  |  | 3 | 4 |',
    ].join(eol))
    expect(tablePosition(next)?.table.rows).toHaveLength(4)
  })

  it('round trips multiline values, tabs, quotes and literal pipes', () => {
    const text = '"One\nTwo"\t"say ""hello"""\n"A\tB"\tx|y'
    const state = session('', 0)
    const next = state.update(pasteGrid(state, null, text)!).state
    expect(next.sliceDoc()).toBe('| One<br>Two | say "hello" |\n| --- | --- |\n| A\tB | x\\|y |')
    const selected = next.update({selection: selectCells(tablePosition(next)!, {row: 1, col: 1})}).state
    expect(copiedCells(selected, selectedBlock(selected)!)).toBe(text)
  })

  it('recognizes a spreadsheet column without treating paragraphs as a grid', () => {
    const state = session(grid)
    expect(pasteGrid(state, null, 'a\nb')).toBeNull()
    const next = state.update(pasteGrid(state, null, 'a\nb', 'spreadsheet')!).state
    expect(next.sliceDoc()).toBe(grid.replace('Task', 'a').replace('Docs', 'b'))
  })

  it('fills a selection with a single value', () => {
    const state = session(grid)
    const selected = state.update({selection: selectAxis(tablePosition(state)!, 'row')}).state
    const next = selected.update(pasteGrid(selected, selectedBlock(selected), 'Hello')!).state
    expect(next.sliceDoc().split('\n')[0]).toBe('| Hello | Hello | Hello |')
  })

  it('keeps mismatched data inside the active cell of a selection', () => {
    const state = session(grid)
    const selected = state.update({ selection: selectAxis(tablePosition(state)!, 'row') }).state
    const next = selected.update(pasteGrid(selected, selectedBlock(selected), 'a\tb\nc\td')!).state
    expect(next.sliceDoc()).toBe(grid.replace('State', 'a\tb<br>c\td'))
  })

  it('declines a small paste that would create an enormous grid', () => {
    const state = session(grid + '\n| x | y | z |'.repeat(120))
    expect(pasteGrid(state, null, 'x\t'.repeat(100))).toBeNull()
  })

  it('leaves ordinary text, code, ragged rows and locked notes alone', () => {
    const text = 'a\tb\nc\td'
    expect(pasteGrid(session('abc'), null, text)).toBeNull()
    expect(pasteGrid(session('~~~\n\n~~~', 4), null, text)).toBeNull()
    expect(pasteGrid(session('', 0), null, 'a\tb\nc')).toBeNull()
    expect(pasteGrid(session(grid, 2, true), null, text)).toBeNull()
  })

  it('extends an unpiped table even when the last existing value is cleared', () => {
    const state = session('A | B\n--- | ---\nx | y', 20)
    const next = state.update(pasteGrid(state, null, '\tC')!).state
    expect(tablePosition(next)?.table.separator).toHaveLength(3)
    expect(next.sliceDoc()).toContain('x |  | C |')
  })
})
