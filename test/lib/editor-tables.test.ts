import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { markdownEditor } from '@/features/workspace/editor/setup'
import { livePreview } from '@/lib/editor/live-preview'
import { copiedCells, pasteGrid, replaceCells } from '@/lib/editor/table-clipboard'
import { tableEdit, type TableAction } from '@/lib/editor/table-commands'
import { tableKey } from '@/lib/editor/table-keys'
import { afterPosition, extendCells, selectAxis, selectCells, selectedBlock, tablePosition } from '@/lib/editor/table-selection'
import { emptyTable } from '@/lib/editor/tables'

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

  it.each(['\n', '\r\n'])('keeps an untouched cell anchored during structural edits with %j', eol => {
    const doc = grid.replaceAll('\n', eol)
    const state = session(doc, doc.indexOf('Alex'))
    const anchor = doc.indexOf('Task') + 2
    for (const action of [
      'Insert row above', 'Insert row below', 'Delete row', 'Move row down', 'Sort ascending',
      'Insert column right', 'Delete column', 'Move column right', 'Align center', 'Align right',
    ] as const) {
      const tr = state.update(tableEdit(state, tablePosition(state)!, action)!)
      expect(tr.changes.mapPos(anchor), action).toBe(tr.newDoc.toString().indexOf('Task') + 2)
      expect(tr.newDoc.toString().replaceAll(eol, ''), action).not.toMatch(/[\r\n]/)
      expect(tablePosition(tr.state), action).not.toBeNull()
    }
  })

  it.each(['Insert column right', 'Move column left'] as const)(
    'keeps an unpiped trailing backslash separate from a new delimiter on %s', action => {
      const doc = 'A|B\n---|---\nx|y\\'
      const state = session(doc, doc.length)
      const changed = edit(state, action)
      expect(changed.sliceDoc()).toContain('y\\ |')
      expect(tablePosition(changed)?.table.rows).toHaveLength(2)
    },
  )

  it.each(['A | B\n--- | ---\nx | y', '|A|B\n|---|---\n|x|y\\'])(
    'keeps a one-column table after removing the first column of %j', doc => {
      const next = edit(session(doc, doc.indexOf('A')), 'Delete column')
      const at = tablePosition(next)!
      expect(at.table.separator).toHaveLength(1)
      expect(at.table.rows).toHaveLength(2)
      expect(at.table.rows.map(r => next.sliceDoc(r.cells[0].from, r.cells[0].to))).toEqual(['B', doc.slice(doc.indexOf('y'))])
    },
  )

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

  it.each(['\n', '\r\n'])('crosses both table edges in one keypress without stopping on markup with %j', eol => {
    for (const source of [grid, emptyTable, '| A | B |\n| --- | --- |', 'A | B\n--- | ---\nx | y']) {
      const table = source.replaceAll('\n', eol)
      const before = 'Text' + eol
      const doc = before + eol + table + eol + eol + 'Next'
      const first = doc.indexOf(table) + (table.startsWith('|') ? 2 : 0)
      for (const locked of [false, true]) {
        const above = session(doc, before.length, locked)
        const entered = above.update(tableKey(above, 'ArrowRight')!).state
        expect(entered.selection.main.head).toBe(first)
        expect(entered.doc).toBe(above.doc)
        const left = entered.update(tableKey(entered, 'ArrowLeft')!).state
        expect(left.selection.main.head).toBe(before.length)
        expect(left.doc).toBe(above.doc)
        const below = session(doc, doc.indexOf(table) + table.length + eol.length, locked)
        const last = tablePosition(entered)!.table.rows.at(-1)!.cells.at(-1)!
        const back = below.update(tableKey(below, 'ArrowLeft')!).state
        expect(back.selection.main.head).toBe(last.to)
        expect(tablePosition(back)).not.toBeNull()
        expect(back.doc).toBe(below.doc)
        const right = back.update(tableKey(back, 'ArrowRight')!).state
        expect(right.selection.main.head).toBe(below.selection.main.head)
        expect(right.doc).toBe(below.doc)
      }
      expect(tableKey(session(doc, 4), 'ArrowRight')).toBeNull()
    }
  })

  it.each(['\n', '\r\n'])('keeps the right edge when clearing the last unpiped cell with %j', eol => {
    const doc = ['A | B', '--- | ---', 'x | y', '', 'After'].join(eol)
    const start = session(doc, doc.indexOf('y'))
    const cell = tablePosition(start)!.table.rows[1].cells[1]
    const cleared = start.update(replaceCells(start, [[cell]])!).state
    expect(cleared.sliceDoc()).toBe(doc.replace('x | y', 'x |  |'))
    expect(tablePosition(cleared)?.col).toBe(1)
  })

  it('leaves actual paragraph positions, ranges and code examples alone', () => {
    const above = session('Above\n\n' + grid, 6)
    expect(tableKey(above.update({ selection: { anchor: 1, head: 6 } }).state, 'ArrowRight')).toBeNull()
    expect(tableKey(session('~~~\n\n' + grid + '\n~~~', 4), 'ArrowRight')).toBeNull()
    expect(tableKey(session('Text\n\nOther | text', 5), 'ArrowRight')).toBeNull()
    expect(tableKey(session(grid, 3), 'ArrowLeft')).toBeNull()
  })

  it('separates the last cell from the paragraph after it even at the same offset', () => {
    for (const table of [grid, emptyTable, '| A | B |\n| --- | --- |', 'A | B\n--- | ---\nx | y']) {
      const start = session(table)
      const last = tablePosition(start)!.table.rows.at(-1)!.cells.at(-1)!.to
      const inside = start.update({ selection: { anchor: last } }).state
      const outside = inside.update(tableKey(inside, 'ArrowRight')!).state
      expect(outside.selection.main.head).toBe(table.length)
      expect(outside.doc).toBe(inside.doc)
      expect(tablePosition(outside)).toBeNull()
      const prefix = 'Intro\n\n'
      const shifted = outside.update({ changes: { from: 0, insert: prefix } }).state
      expect(tablePosition(shifted)).toBeNull()
      const back = shifted.update(tableKey(shifted, 'ArrowLeft')!).state
      expect(back.selection.main.head).toBe(prefix.length + last)
      expect(tablePosition(back)).not.toBeNull()
    }
  })

  it.each(['\n', '\r\n'])('keeps a vertical exit below the final row through repeat and peer edits (%j)', eol => {
    for (const source of [grid, emptyTable, '| A | B |\n| --- | --- |', 'A | B\n--- | ---\nx | y']) {
      const doc = source.replaceAll('\n', eol)
      const start = session(doc)
      const cells = tablePosition(start)!.table.rows.at(-1)!.cells
      const last = start.update({ selection: { anchor: cells.at(-1)!.to } }).state
      const below = last.update(tableKey(last, 'ArrowDown')!).state
      const repeated = below.update(tableKey(below, 'ArrowDown')!).state
      expect(repeated.doc).toBe(start.doc)
      expect(tablePosition(repeated)).toBeNull()
      const prefix = 'Intro' + eol + eol
      const shifted = repeated.update({ changes: { from: 0, insert: prefix } }).state
      const entered = shifted.update(tableKey(shifted, 'ArrowUp')!).state
      expect(entered.selection.main.head).toBe(prefix.length + cells[0].from)
      expect(tablePosition(entered)).toMatchObject({ row: tablePosition(last)!.row, col: 0 })
      expect(entered.doc).toBe(shifted.doc)
    }
  })

  it('separates inline commands, completions and dropped files after a table', () => {
    for (const table of [grid, 'A | B\n--- | ---\nx | y']) {
      const start = session(table)
      const anchor = tablePosition(start)!.table.rows.at(-1)!.cells.at(-1)!.to
      const last = start.update({ selection: { anchor } }).state
      const outside = last.update(tableKey(last, 'ArrowRight')!).state
      for (const [userEvent, insert] of [
        ['input.format', '``'], ['input.complete', '[[Link]]'], ['input.drop', '\n![Logo](logo.png)'],
      ]) {
        const next = outside.update({ changes: { from: table.length, insert }, userEvent }).state
        expect(next.sliceDoc()).toBe(table + '\n\n' + insert.trimStart())
      }
      const drop = start.update({ changes: { from: table.length, insert: '\n[File](file.md)' }, userEvent: 'input.drop' })
      expect(drop.state.sliceDoc()).toBe(table + '\n\n[File](file.md)')
      const format = last.update({ changes: { from: anchor, insert: '``' }, userEvent: 'input.format' })
      expect(format.state.sliceDoc()).toBe(table.slice(0, anchor) + '``' + table.slice(anchor))
    }
  })

  it('keeps boundaries intact when typing, pasting and navigating blank cells', () => {
    const state = session(emptyTable)
    const paste = state.update(state.replaceSelection('a|b\nc'), { userEvent: 'input.paste' })
    expect(paste.newDoc.toString()).toBe(emptyTable.replace('|  |', '| a\\|b<br>c |'))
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

  it.each(['\n', '\r\n'])('starts a paragraph beyond the last hidden delimiter with %j', eol => {
    for (const table of [grid.replaceAll('\n', eol), 'A | B' + eol + '--- | ---']) {
      const state = session(table, table.length)
      for (const [text, userEvent] of [['x', 'input.type'], ['one\ntwo', 'input.paste'], ['\nx', 'input.paste']]) {
        const next = state.update(state.replaceSelection(text), { userEvent }).state
        expect(next.sliceDoc()).toBe(table + eol + eol + text.trimStart().replaceAll('\n', eol))
        expect(next.selection.main.head).toBe(next.doc.length)
        expect(tablePosition(next, 2)?.table.to).toBe(table.length)
      }
    }
  })

  it.each(['\n', '\r\n'])('preserves the required separator after a table with %j', eol => {
    const table = grid.replaceAll('\n', eol)
    const blank = table.length + eol.length
    const after = blank + eol.length
    const doc = table + eol + eol + 'Next'
    for (const [from, to] of [[table.length, blank], [blank, after], [table.length, after]]) {
      for (const forward of [true, false]) {
        const state = session(doc, forward ? from : to)
        const next = state.update({ changes: { from, to }, userEvent: forward ? 'delete.forward' : 'delete.backward' }).state
        expect(next.sliceDoc()).toBe(doc)
        if (forward) expect(next.selection.main.head).toBe(after)
        else expect(next.selection.main).toMatchObject({ from: 0, to: table.length })
      }
    }
    const extra = session(table + eol.repeat(3) + 'Next', after)
    expect(extra.update({ changes: { from: blank, to: after }, userEvent: 'delete.backward' }).state.sliceDoc()).toBe(doc)
  })

  it('keeps actual cells editable and protects the hidden outer pipes', () => {
    const bare = 'A | B\n--- | ---\nX | Y'
    const cell = session(bare, bare.length)
    expect(cell.update(cell.replaceSelection('z'), { userEvent: 'input.type' }).state.sliceDoc()).toBe(bare + 'z')
    const end = session(grid, grid.length)
    const back = end.update({ changes: { from: grid.length - 1, to: grid.length }, userEvent: 'delete.backward' }).state
    expect(back.sliceDoc()).toBe(grid)
    expect(back.selection.main).toMatchObject({ from: 0, to: grid.length })
    const start = session(grid, 0)
    expect(start.update({ changes: { from: 0, to: 1 }, userEvent: 'delete.forward' }).state.sliceDoc()).toBe(grid)
    expect(start.update(start.replaceSelection('Above'), { userEvent: 'input.type' }).state.sliceDoc()).toBe('Above\n\n' + grid)
  })

  it.each(['Task', 'App', 'Ready', ''])('lets Backspace remove a space just typed after %j', value => {
    const pos = value ? grid.indexOf(value) + value.length : grid.lastIndexOf('  ') + 1
    const start = session(grid, pos)
    const typed = start.update(start.replaceSelection(' '), { userEvent: 'input.type' }).state
    expect(tableKey(typed, 'Backspace')).toBeNull()
    const deleted = typed.update({
      changes: { from: pos, to: pos + 1 }, userEvent: 'delete.backward',
    })
    expect(deleted.newDoc.toString()).toBe(grid)
    expect(deleted.newSelection.main.head).toBe(pos)
  })

  it.each(['\n', '\r\n'])('puts the exit paragraph at the start of its line with %j', eol => {
    const source = grid.replaceAll('\n', eol)
    for (const count of [0, 1, 2, 3, 4]) {
      for (const suffix of count >= 2 ? ['', 'Next'] : ['']) {
        const state = session(source + eol.repeat(count) + suffix)
        const next = state.update(tableKey(state, 'Mod-Enter')!).state
        expect(next.selection.main.head).toBe(source.length + 2 * eol.length)
        expect(next.sliceDoc()).toBe(source + eol.repeat(Math.max(count, suffix ? 4 : 2)) + suffix)
      }
    }
  })

  it('keeps line keys and Shift+Enter in the active cell of a rectangle', () => {
    const state = session(grid, grid.indexOf('Docs'))
    const selection = selectCells(tablePosition(state)!, { row: 1, col: 2 })
    const rectangle = state.update({ selection }).state
    for (const key of ['Home', 'End', 'Shift-Home', 'Shift-End', 'Mod-Shift-ArrowLeft', 'Shift-Enter']) {
      const next = rectangle.update(tableKey(rectangle, key)!).state
      expect(next.selection.ranges, key).toHaveLength(1)
      expect(next.selection.main.from, key).toBeGreaterThanOrEqual(grid.indexOf('Draft'))
      expect(next.selection.main.to, key).toBeLessThanOrEqual(grid.indexOf('Draft') + 5)
      expect(next.sliceDoc(), key).toBe(grid)
    }
  })

  it('normalizes native jumps to either hidden pipe on every row', () => {
    const state = session(grid)
    for (const { from, to, cells } of tablePosition(state)!.table.rows) {
      for (const [anchor, expected] of [[from, cells[0].from], [to, cells.at(-1)!.to]]) {
        const next = state.update({ selection: { anchor }, userEvent: 'select' })
        expect(next.newSelection.main.head).toBe(expected)
      }
    }
  })

  it.each(['# ', '## ', '> ', '- ', '- [ ] ', '1. '])(
    'preserves the grid when removing the following block prefix %j', marker => {
      const start = grid.length + 1
      const state = session(grid + '\n' + marker + 'Notes', start + marker.length)
      const tr = state.update({
        changes: { from: start, to: start + marker.length }, selection: { anchor: start }, userEvent: 'delete.backward',
      })
      expect(tr.newDoc.toString()).toBe(grid + '\n\nNotes')
      expect(tr.newSelection.main.head).toBe(start + 1)
      expect(tablePosition(tr.state, 2)?.table.rows).toHaveLength(3)
    },
  )

  it('leaves an adjacent block alone if its marker survives or a peer removes it', () => {
    const start = grid.length + 1
    const state = session(grid + '\n## Notes', start + 1)
    const changes = { from: start, to: start + 1 }
    expect(state.update({ changes, userEvent: 'delete.backward' }).newDoc.toString()).toBe(grid + '\n# Notes')
    expect(state.update({ changes: { from: start, to: start + 3 } }).newDoc.toString()).toBe(grid + '\nNotes')
  })

  it.each(['\n', '\r\n'])('deletes just the table and its own spacing with %j', eol => {
    const table = grid.replaceAll('\n', eol)
    const gap = eol.repeat(2)
    for (const [before, after, expected, caret] of [
      ['', '', '', 0],
      ['', gap + 'After', 'After', 0],
      ['Before' + gap, '', 'Before', 6],
      ['Before' + gap, eol, 'Before' + eol, 6 + eol.length],
      ['Before' + gap, gap + 'After', 'Before' + gap + 'After', 6 + eol.length],
      ['Before' + gap, gap + table, 'Before' + gap + table, 6 + eol.length],
    ] as const) {
      const state = session(before + table + after, before.length + 2)
      const next = edit(state, 'Delete table')
      expect(next.sliceDoc()).toBe(expected)
      expect(next.selection.main).toMatchObject({ anchor: caret, head: caret })
    }
  })

  it('allows deleting header-only and unpiped grids', () => {
    for (const table of ['A | B\n--- | ---', 'A | B\n--- | ---\nx | y', emptyTable]) {
      expect(edit(session(table, 0), 'Delete table').sliceDoc()).toBe('')
    }
  })

  it.each(['\n', '\r\n'])('leaves the closing Properties line intact when deleting the last table with %j', eol => {
    const header = ['---', 'title: Draft', '---', ''].join(eol)
    for (const gap of ['', eol]) {
      const doc = header + gap + grid.replaceAll('\n', eol)
      const next = edit(session(doc, doc.indexOf('Docs')), 'Delete table')
      expect(next.sliceDoc()).toBe(header)
      expect(next.selection.main.head).toBe(header.length)
    }
  })

  it('protects literal pipes and adjacent dividers from partial edits', () => {
    const source = grid.replace('Docs', 'a\\|b')
    const slash = source.indexOf('\\')
    for (const start of [slash, slash + 1]) {
      const state = session(source, start)
      const next = state.update({ changes: { from: start, to: start + 1 }, userEvent: 'delete.forward' }).state
      expect(next.sliceDoc()).toBe(grid.replace('Docs', 'ab'))
    }
    const compact = '|A|B|\n|-|-|\n|C|D|'
    for (const [doc, pos] of [[compact, compact.indexOf('D') + 1], [source, slash]] as const) {
      const state = session(doc, pos)
      const typed = state.update(state.replaceSelection('\\'), { userEvent: 'input.type' }).state
      expect(tablePosition(typed, pos)?.table.rows.length).toBe(tablePosition(state)!.table.rows.length)
      const remote = state.update({ changes: { from: pos, insert: '\\' } }).state
      expect(remote.sliceDoc()).toBe(doc.slice(0, pos) + '\\' + doc.slice(pos))
    }
  })

  it('keeps vertical and line navigation in locked cells without enabling editing', () => {
    const locked = session(grid, grid.indexOf('Task'), true)
    const down = locked.update(tableKey(locked, 'ArrowDown')!).state
    expect(down.selection.main.head).toBe(grid.indexOf('Docs') + 4)
    expect(down.update(tableKey(down, 'Home')!).state.selection.main.head).toBe(grid.indexOf('Docs'))
    expect(down.update(tableKey(down, 'ArrowUp')!).state.selection.main.head).toBe(grid.indexOf('Task') + 4)
    for (const key of ['Tab', 'Enter', 'Shift-Enter', 'Mod-Enter', 'Delete', 'Backspace'])
      expect(tableKey(down, key)).toBeNull()
    expect(down.doc).toBe(locked.doc)
  })

  it('selects the preceding table when Backspace is pressed between two grids', () => {
    const doc = grid + '\n\n' + emptyTable
    const state = session(doc, grid.length + 1)
    const backspace = tableKey(state, 'Backspace') ?? {
      changes: { from: grid.length, to: grid.length + 1 }, userEvent: 'delete.backward',
    }
    const selected = state.update(backspace).state
    expect(selected.sliceDoc()).toBe(doc)
    expect(selected.selection.main).toMatchObject({ from: 0, to: grid.length })
    expect(selected.update(selected.replaceSelection(''), { userEvent: 'delete.selection' }).state.sliceDoc()).toBe(emptyTable)
  })

  it('keeps Select All distinct from selecting every cell, even from an empty value', () => {
    const state = session(grid, grid.lastIndexOf('  ') + 1)
    const cell = state.update(tableKey(state, 'Mod-a')!).state
    expect(cell.selection.main.empty).toBe(true)
    const whole = cell.update(tableKey(cell, 'Mod-a')!).state
    expect(whole.selection.main).toMatchObject({ from: 0, to: grid.length })
    expect(tableKey(whole, 'Mod-a')).toBeNull()
    expect(whole.update(tableKey(whole, 'Delete')!).state.sliceDoc()).toBe('')

    const all = selectCells(tablePosition(state, 2)!, { row: 2, col: 2 })
    const rectangle = state.update({ selection: all }).state
    const cleared = rectangle.update(tableKey(rectangle, 'Delete')!).state
    expect(cleared.sliceDoc()).toBe(grid.replace(/Task|Owner|State|Docs|\*\*Alex\*\*|Draft|App|Ready/g, ''))
    for (const selected of [whole, rectangle]) {
      const below = selected.update(tableKey(selected, 'ArrowDown')!).state
      expect(tablePosition(below)).toBeNull()
      const back = below.update(tableKey(below, 'ArrowLeft')!).state
      expect(back.selection.main.head).toBe(grid.indexOf('Ready') + 5)
    }
  })

  it('bounds word selections to a value and restores the caret when shrinking a table selection', () => {
    const start = grid.indexOf('App')
    const anchor = start + 3
    const state = session(grid, anchor)
    const word = state.update({ selection: { anchor, head: start - 2 }, userEvent: 'select' }).state
    expect(word.selection.main).toMatchObject({ anchor, head: start })
    expect(word.update(word.replaceSelection('Name'), { userEvent: 'input.type' }).state.sliceDoc())
      .toBe(grid.replace('App', 'Name'))
    const cell = word.update(tableKey(word, 'Mod-a')!).state
    const whole = cell.update(tableKey(cell, 'Mod-a')!).state
    expect(whole.selection.main).toMatchObject({ from: 0, to: grid.length })
    const shrink = whole.update({ selection: { anchor: 0, head: grid.length - 1 }, userEvent: 'select' }).state
    expect(shrink.selection.main).toMatchObject({ empty: true, head: cell.selection.main.head })
  })

  it.each(['\n', '\r\n'])('crosses tables in one step after selecting the adjacent break (%j)', eol => {
    const doc = ['Before', '', ...grid.split('\n'), '', 'After'].join(eol)
    const first = doc.indexOf('|'), last = doc.lastIndexOf('|') + 1
    for (const [anchor, near, far] of [[first - eol.length, first, last], [last + eol.length, last, first]]) {
      const start = session(doc, anchor)
      const move = { selection: { anchor, head: doc.indexOf('Docs') }, userEvent: 'select' }
      const boundary = start.update(move).state
      expect(boundary.selection.main).toMatchObject({ anchor, head: near })
      const across = boundary.update(move).state
      expect(across.selection.main).toMatchObject({ anchor, head: far })
      expect(across.update(move).state.selection.main).toMatchObject({ anchor, head: near })
      const next = boundary.update(boundary.replaceSelection('q'), { userEvent: 'input.type' }).state
      const expected = anchor < near ? doc.replace('Before', 'Before' + eol + 'q') : doc.replace('After', 'q' + eol + 'After')
      expect(next.sliceDoc()).toBe(expected)
    }
  })

  it('cancels a pending table deletion when composition clears the selection before typing', () => {
    const inside = session(grid, grid.indexOf('Ready'))
    const below = inside.update(tableKey(inside, 'ArrowDown')!).state
    const selected = below.update({
      changes: { from: grid.length - 1, to: grid.length }, userEvent: 'delete.backward',
    }).state
    expect(selected.selection.main).toMatchObject({ from: 0, to: grid.length })
    const start = selected.update({ changes: { from: 0, to: grid.length }, userEvent: 'input' }).state
    expect(start.sliceDoc()).toBe(grid)
    expect(afterPosition(start)).toBe(grid.length)
    const typed = start.update(start.replaceSelection('你'), { userEvent: 'input.type.compose' }).state
    expect(typed.sliceDoc()).toBe(grid + '\n\n你')
  })

  it('releases the outside caret when a peer replaces the table with prose', () => {
    const inside = session(grid, grid.indexOf('Ready'))
    const below = inside.update(tableKey(inside, 'ArrowDown')!).state
    const remote = below.update({ changes: { from: 0, to: grid.length, insert: 'Notes' } }).state
    expect(afterPosition(remote)).toBeUndefined()
    expect(tableKey(remote, 'Home')).toBeNull()
  })

  it.each([false, true])('stays outside a final cell edited by a peer (pending Backspace %s)', pending => {
    const doc = 'A | B\n--- | ---\nx | y'
    const inside = session(doc, doc.length)
    const below = inside.update(tableKey(inside, 'ArrowDown')!).state
    const state = pending ? below.update({
      changes: { from: doc.length - 1, to: doc.length }, userEvent: 'delete.backward',
    }).state : below
    if (pending) expect(state.selection.main).toMatchObject({ from: 0, to: doc.length })
    const remote = state.update({ changes: { from: doc.length, insert: 'es' } }).state
    expect(remote.sliceDoc()).toBe(doc + 'es')
    expect(remote.selection.main).toMatchObject({ empty: true, head: remote.doc.length })
    expect(tablePosition(remote)).toBeNull()
    const typed = remote.update(remote.replaceSelection('New'), { userEvent: 'input.type' }).state
    expect(typed.sliceDoc()).toBe(doc + 'es\n\nNew')
  })

  it('protects compact dividers when word deletion extends past a cell', () => {
    const doc = '|A|B|\n|-|-|\n|a\\b|c|'
    const pos = doc.indexOf('b')
    const state = session(doc, pos)
    const deleted = state.update({ changes: { from: pos, to: pos + 2 }, userEvent: 'delete.forward' }).state
    expect(deleted.sliceDoc()).toBe(doc.replace('b|', ' |'))
    expect(tablePosition(deleted)?.table.rows).toHaveLength(2)
  })

  it('keeps the paragraph separate when deleting a selection and still allows removing the whole grid', () => {
    const doc = grid + '\n\nNext'
    const state = session(doc)
    const selected = state.update({ selection: { anchor: grid.length, head: doc.indexOf('Next') + 1 } }).state
    const trimmed = selected.update(selected.replaceSelection(''), { userEvent: 'delete.selection' }).state
    expect(trimmed.sliceDoc()).toBe(grid + '\n\next')
    const all = state.update({ selection: { anchor: 0, head: doc.length } }).state
    expect(all.update(all.replaceSelection(''), { userEvent: 'delete.selection' }).state.doc.length).toBe(0)
    const spaces = session(grid + '\n  ', grid.length)
    const forward = spaces.update({ changes: { from: grid.length, to: grid.length + 1 }, userEvent: 'delete.forward' }).state
    expect(forward.sliceDoc()).toBe(grid + '\n  ')
    expect(forward.selection.main.head).toBe(grid.length + 1)
  })

  it('only adds a separator for local input immediately outside a rendered table', () => {
    for (const [before, event, value] of [
      [grid + '\n\n', 'input.type', 'x'],
      [grid + '\n', 'input.type', '\n'],
      [grid + '\n', 'remote', 'x'],
      [grid, 'remote', 'x'],
      [grid, 'input.table', 'x'],
      ['~~~\n' + grid + '\n', 'input.type', 'x'],
    ]) {
      const state = session(before, before.length)
      expect(state.update(state.replaceSelection(value), { userEvent: event }).state.sliceDoc()).toBe(before + value)
    }
  })

  it('leaves locked notes, code and malformed rows untouched', () => {
    const locked = session(grid, 2, true)
    expect(tableEdit(locked, tablePosition(locked)!, 'Delete column')).toBeNull()
    expect(tableEdit(locked, tablePosition(locked)!, 'Delete table')).toBeNull()
    expect(tableKey(locked, 'Enter')).toBeNull()
    for (const doc of ['~~~\n' + grid + '\n~~~', grid + '\n| missing |']) {
      expect(tablePosition(session(doc, doc.indexOf('Task')))).toBeNull()
    }
  })
})

describe('spreadsheet paste', () => {
  it.each(['\n', '\r\n'])('preserves whitespace outside the pipes with %j', eol => {
    const doc = ['  |A|B|  ', '  |-|-|  ', '  |c|d|  '].join(eol)
    const state = session(doc, doc.indexOf('d'))
    expect(tablePosition(state)).toMatchObject({ row: 1, col: 1 })
    const added = edit(state, 'Insert column right')
    expect(added.sliceDoc()).toBe(['  |A|B|  |  ', '  |-|-| --- |  ', '  |c|d|  |  '].join(eol))
    expect(edit(added, 'Delete column').sliceDoc()).toBe(doc)
    const pasted = state.update(pasteGrid(state, null, 'e\tf')!).state
    expect(pasted.sliceDoc()).toBe(['  |A|B|  |  ', '  |-|-| --- |  ', '  |c|e| f |  '].join(eol))
    expect(tablePosition(pasted)?.table.separator).toHaveLength(3)
  })

  it('escapes a text drop according to the destination, even when the selection is elsewhere', () => {
    const src = 'Intro\n\n' + grid
    const pos = src.indexOf('Docs')
    const insert = 'a|b\nc'
    for (const [anchor, from, expected] of [[0, pos, 'a\\|b<br>c'], [pos, 0, insert]] as const) {
      const state = session(src, anchor)
      const tr = state.update({
        changes: { from, insert }, selection: { anchor: from, head: from + insert.length }, userEvent: 'input.drop',
      })
      expect(tr.newDoc.toString()).toBe(src.slice(0, from) + expected + src.slice(from))
      expect(tr.newSelection.main).toMatchObject({ from, to: from + expected.length })
    }
  })

  it('moves multiline text into a cell without overwriting the neighboring cells', () => {
    const src = 'one\nline\n\n' + grid
    const pos = src.indexOf('Docs')
    const state = session(src).update({ selection: { anchor: 0, head: 8 } }).state
    const tr = state.update({
      changes: [{ from: 0, to: 8 }, { from: pos, insert: 'one\nline' }],
      selection: { anchor: pos - 8, head: pos }, userEvent: 'move.drop',
    })
    expect(tr.newDoc.toString()).toBe('\n\n' + grid.replace('Docs', 'one<br>lineDocs'))
    expect(tablePosition(tr.state)?.table.rows).toHaveLength(3)
  })

  it('moves a multiline value into prose and keeps an empty outer cell', () => {
    const value = 'a\\|b<br>c'
    const src = 'A | B\n--- | ---\n' + value + ' | d\n\nNext'
    const from = src.indexOf(value)
    const pos = src.indexOf('Next')
    const state = session(src).update({ selection: { anchor: from, head: from + value.length } }).state
    const tr = state.update({
      changes: [{ from, to: from + value.length }, { from: pos, insert: value }],
      selection: { anchor: pos - value.length, head: pos }, userEvent: 'move.drop',
    })
    expect(tr.state.sliceDoc()).toBe('A | B\n--- | ---\n|  | d\n\na|b\ncNext')
    const { main } = tr.newSelection
    expect(tr.state.sliceDoc(main.from, main.to)).toBe('a|b\nc')
    expect(tablePosition(tr.state, from + 1)?.table.rows).toHaveLength(2)
  })

  it('counts backslashes already in the cell when pasting a pipe', () => {
    for (const prefix of ['\\', '\\\\']) {
      const doc = grid.replace('Docs', 'Docs' + prefix)
      const pos = doc.indexOf(prefix) + prefix.length
      const state = session(doc, pos)
      const next = state.update(state.replaceSelection('|new\nline'), { userEvent: 'input.paste' }).state
      const escaped = prefix.length === 1 ? '\\' : '\\\\\\'
      expect(next.sliceDoc()).toBe(grid.replace('Docs', 'Docs' + escaped + '|new<br>line'))
      expect(tablePosition(next)?.table.rows).toHaveLength(3)
    }
  })

  it('keeps dividers after pasted backslashes in compact cells', () => {
    const doc = '|A|B|\n|-|-|\n|C|D|'
    const state = session(doc, doc.indexOf('C'))
    const text = 'one\\\ttwo\\\\'
    for (const target of [state, state.update({ selection: selectAxis(tablePosition(state)!, 'row') }).state]) {
      const pasted = target.update(pasteGrid(target, selectedBlock(target), text)!).state
      expect(pasted.sliceDoc()).toBe(doc.replace('|C|D|', '|one\\ |two\\\\|'))
      expect(tablePosition(pasted)?.table.rows).toHaveLength(2)
    }
  })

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

  it('keeps the caret in the first pasted empty cell when adding an outer pipe', () => {
    const state = session('a | b\n--- | ---\nc | d', 0)
    const pasted = state.update(pasteGrid(state, null, '\tX\nY\tZ')!).state
    expect(pasted.selection.main.head).toBe(2)
    const typed = pasted.update(pasted.replaceSelection('z'), { userEvent: 'input.type' }).state
    expect(typed.sliceDoc()).toBe('| z | X\n--- | ---\nY | Z')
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
