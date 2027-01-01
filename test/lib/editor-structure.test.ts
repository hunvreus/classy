import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, RangeSet } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { blockRevision } from '@/lib/editor/incremental-markdown'
import { livePreview } from '@/lib/editor/live-preview'
import { propertyEdits } from '@/lib/editor/property-edits'
import { propertySession } from '@/lib/editor/property-session'
import { references } from '@/lib/editor/references'
import { tablePosition } from '@/lib/editor/table-selection'
import { visualElements } from '@/lib/editor/visual-elements'

function parsed(state: EditorState) {
  const tree = ensureSyntaxTree(state, state.doc.length, 1000)
  if (!tree) throw new Error('Unfinished editor parse')
  return tree === syntaxTree(state) ? state : state.update({}).state
}

function open(doc: string) {
  return parsed(EditorState.create({ doc, extensions: [markdownEditor, livePreview()] }))
}

describe('Incremental Visual layout', () => {
  it('maps previews and markers above and below typing and handles a new selection in the same edit', () => {
    const doc = [
      'Text[^a] and &amp; [site][url].', '', 'Plain paragraph.', '', 'A $formula$ here.', '',
      '> [!TIP]', '> Read this.', '', '[url]: /old', '', '[^a]: A note.', '', 'Other text.\n\n'.repeat(25),
    ].join('\n')
    let state = open(doc)
    const insert = doc.indexOf('Plain') + 1
    for (const [find, value, caret] of [
      ['Plain', 'loud', '$formula$'], ['Plain', '.', 'Text'], ['Plain', ' &amp;', 'here'],
      ['A $formula', 'x', '$formula$'], ['[url]: /old', '/new', 'site'],
    ]) {
      const text = state.sliceDoc()
      const from = find === 'Plain' ? insert : text.indexOf(find) + find.length
      const change = { from: find === '[url]: /old' ? from - 4 : from, to: from, insert: value }
      const head = state.changes(change).apply(state.doc).toString().indexOf(caret) + 2
      state = parsed(state.update({ changes: change, selection: { anchor: head }, filter: false }).state)
      const fresh = open(state.sliceDoc()).update({ selection: { anchor: head }, filter: false }).state
      const actual = state.field(visualElements)
      const expected = fresh.field(visualElements)
      expect(RangeSet.eq([actual.previews], [expected.previews])).toBe(true)
      expect(RangeSet.eq([actual.decorations], [expected.decorations])).toBe(true)
      expect(RangeSet.eq([actual.atomic], [expected.atomic])).toBe(true)
      expect(references(state)).toEqual(references(fresh))
    }
  })

  it.each(['\n', '\r\n'])('matches a fresh parse after edits above reused blocks with %j', eol => {
    const content = [
      'Plain text', '', 'Text[^a] &amp; [link][ref]', '', '| Name | Value |', '| --- | --- |', '| One | Two |', '',
      'More paragraphs.\n\n'.repeat(100), '$x$ and <b>bold</b>', '', '[ref]: https://example.org',
    ].join('\n').replaceAll('\n', eol)
    let state = open(content)
    const prefix = ['---', 'status: Draft', '---', '', ''].join(eol)
    const fence = '~~~' + eol
    for (const change of [
      { from: 0, insert: prefix },
      { from: prefix.length + content.length, insert: eol + eol + '[^a]: Definition' },
      { from: prefix.length, insert: fence },
      { from: prefix.length, to: prefix.length + fence.length },
      { from: 0, to: prefix.length },
      { from: content.indexOf('Two'), insert: ' | ' },
    ]) {
      state = parsed(state.update({ changes: change }).state)
      const doc = state.sliceDoc()
      const fresh = open(doc)
      const pos = doc.indexOf('Two')
      expect(tablePosition(state, pos)).toEqual(tablePosition(fresh, pos))
      expect(references(state)).toEqual(references(fresh))
      const actual = state.field(visualElements)
      const expected = fresh.field(visualElements)
      expect(RangeSet.eq([actual.previews], [expected.previews])).toBe(true)
      expect(RangeSet.eq([actual.decorations], [expected.decorations])).toBe(true)
      expect(RangeSet.eq([actual.atomic], [expected.atomic])).toBe(true)
    }
    expect(tablePosition(state, state.sliceDoc().indexOf('Two'))).toBeNull()
    expect(references(state).notes.get('a')?.uses).toEqual([4 + content.indexOf('Text[^a]')])
  })
})

describe('Footnote references', () => {
  const sentence = 'Text[^1].'
  const after = '\n\nBody\n\n[^1]: Old note'
  const doc = sentence + after
  const changes = { from: 0, to: sentence.length }

  it('keeps a definition while its last marker is on the clipboard', () => {
    const cut = open(doc).update({ changes, userEvent: 'delete.cut' }).state
    expect(cut.sliceDoc()).toBe(after)
    const paste = cut.update({ changes: { from: 6, insert: sentence }, userEvent: 'input.paste' }).state
    expect(references(paste).notes.get('1')?.uses).toEqual([10])
  })

  it('keeps the definition available for a reference added concurrently', () => {
    const removed = open(doc).update({ changes, userEvent: 'delete.backward' }).state
    expect(removed.sliceDoc()).toBe(after)
    const reused = removed.update({ changes: { from: 6, insert: '[^1]' }, filter: false }).state
    expect(references(reused).notes.get('1')?.uses).toEqual([6])
  })
})

function syntax(state: EditorState) {
  const shape: string[] = []
  syntaxTree(state).iterate({
    enter({ name, from, to }) { shape.push(name + ' ' + from + '-' + to) },
    leave() { shape.push('/') },
  })
  return shape
}

describe('Local Markdown edits', () => {
  it.each(['\n', '\r\n'])('rechecks a distant math opener when a closing fence changes (%j)', eol => {
    const header = ['---', 'status: Draft', '---', '', ''].join(eol)
    const body = ['$$', 'a +', '', 'b +', '', 'x'.repeat(200), ''].join(eol)
    const rest = eol + eol + 'After the formula.' + eol + eol + 'More text.'.repeat(20)
    const close = header.length + body.length
    let state = open(header + body + rest)
    for (const [at, remove, insert] of [[close, 0, '$$'], [close + 1, 1, ''], [close + 1, 0, '$']] as const) {
      state = parsed(state.update({ changes: { from: at, to: at + remove, insert }, filter: false }).state)
      expect(syntax(state)).toEqual(syntax(open(state.sliceDoc())))
      expect(syntaxTree(state).resolveInner(header.length + 1).name).toBe(insert ? 'DisplayMath' : 'Paragraph')
    }
  })

  it.each(['\n', '\r\n'])('distinguishes a divider after a grid from an underlined heading with %j', eol => {
    const doc = ['| A | B |', '| - | - |', '| x | y |', '---', 'Notes', '', 'Foo | Bar', '---'].join(eol)
    const state = open(doc)
    const names: string[] = []
    syntaxTree(state).topNode.getChildren('Table').forEach(t => expect(t.to).toBe(doc.indexOf('---') - 1))
    syntaxTree(state).iterate({ enter(n) {
      if (n.name === 'Document') return
      names.push(n.name)
      return false
    } })
    expect(names).toEqual(['Table', 'HorizontalRule', 'Paragraph', 'SetextHeading2'])
  })

  it('reuses a locally updated table as a fragment for the next multiline edit', () => {
    const rows = Array.from({ length: 256 }, (_, i) => '| Row ' + i + ' | [open][id] |')
    const doc = ['| Name | Value |', '| --- | --- |', ...rows, '', '[id]: /note'].join('\n')
    const start = open(doc)
    const at = doc.indexOf('Row 121')
    const inline = parsed(start.update({ changes: { from: at, insert: '*' }, filter: false }).state)
    expect(blockRevision(syntaxTree(inline))).toBe(blockRevision(syntaxTree(start)))
    const from = inline.sliceDoc().indexOf('| Row 122')
    const next = parsed(inline.update({ changes: { from, insert: '| Extra | text |\n' }, filter: false }).state)
    expect(blockRevision(syntaxTree(next))).not.toBe(blockRevision(syntaxTree(inline)))
    const fresh = open(next.sliceDoc())
    expect(syntax(next)).toEqual(syntax(fresh))
    expect(tablePosition(next, from)).toEqual(tablePosition(fresh, from))
    expect(references(next)).toEqual(references(fresh))
  })

  it('rechecks the preceding paragraph when a divider stops or starts a table', () => {
    const intro = 'Paragraph.\n\n'.repeat(14)
    const source = intro + 'Above *the* table\nno blank line\n| Column | Value |\n| --- | --- |\n| Body | Here |\n\n' + intro
    let state = open(source)
    const from = source.indexOf('---') + 1
    expect(tablePosition(state, source.indexOf('Body'))).not.toBeNull()
    for (const change of [{ from, insert: 'x' }, { from, to: from + 1 }]) {
      state = parsed(state.update({ changes: change, filter: false }).state)
      expect(syntax(state)).toEqual(syntax(open(state.sliceDoc())))
    }
    expect(state.sliceDoc()).toBe(source)
  })

  it('reparses inline Markdown in isolated prose, headers and cells without moving the grid', () => {
    const doc = ['First paragraph.', '', '| Step | Next |', '| --- | --- |', '| Draft | Done |', '',
      'Body text.\n\n'.repeat(30), '## After'].join('\n')
    let state = open(doc)
    const revision = blockRevision(syntaxTree(state))
    for (const [find, insert] of [
      ['First', 'Next, 😀'], ['Next, 😀', 'First'], ['Step', '**Step**'], ['Next', '[Next](link)'],
      ['Draft', 'A \\| B'], ['Done', ''], ['A \\| B', 'Draft'],
    ]) {
      const from = state.sliceDoc().indexOf(find)
      expect(from).toBeGreaterThanOrEqual(0)
      state = parsed(state.update({ changes: { from, to: from + find.length, insert }, filter: false }).state)
      expect(blockRevision(syntaxTree(state))).toBe(revision)
      const fresh = open(state.sliceDoc())
      expect(syntax(state)).toEqual(syntax(fresh))
      expect(tablePosition(state, state.doc.line(5).from)).toEqual(tablePosition(fresh, fresh.doc.line(5).from))
    }
    const from = state.sliceDoc().indexOf('Draft')
    state = parsed(state.update({ changes: { from, insert: '|' }, filter: false }).state)
    expect(blockRevision(syntaxTree(state))).not.toBe(revision)
    expect(tablePosition(state, from)).toBeNull()
    expect(syntax(state)).toEqual(syntax(open(state.sliceDoc())))
  })

  it.each(['\n', '\r\n'])('agrees with parsing the entire document after typing and undo with %j', eol => {
    const body = Array.from({ length: 72 }, (_, i) => '| Step ' + i + ' | *Été* [x][id] |')
    const source = [
      'First paragraph with [a link][id].', '', '| Stage | Value |', '| --- | --- |', ...body, '',
      'After the table[^n].', '', '~~~js', 'const v = 1', '~~~', '', '[id]: /ref', '', '[^n]: Note',
    ].join(eol)
    let state = open(source)
    const changes = [
      ['First', 'Faster'], ['Step 0', 'Start 0'], ['Step 71', 'Final 71'], ['Step 50', '步骤 50'],
      ['Été', 'Été 2'], ['table[^n]', 'table[^next]'], ['[^n]:', '[^next]:'], ['Step 2 ', 'Step 2 | '],
    ]
    const reverse = changes.slice().reverse().map(([a, b]) => [b, a])
    for (const [find, replace] of [...changes, ...reverse]) {
      const from = state.sliceDoc().indexOf(find)
      expect(from).toBeGreaterThanOrEqual(0)
      const start = Number(find[0] === replace[0])
      const tr = state.update({
        changes: { from: from + start, to: from + find.length, insert: replace.slice(start) },
        filter: false,
      })
      state = parsed(tr.state)
      const fresh = open(state.sliceDoc())
      expect(syntax(state)).toEqual(syntax(fresh))
      expect(references(state)).toEqual(references(fresh))
      const pos = state.doc.line(12).from + 3
      expect(tablePosition(state, pos)).toEqual(tablePosition(fresh, pos))
    }
    expect(state.sliceDoc()).toBe(source)
  })

  it('retains distant blocks and uses normal parsing for structural changes', () => {
    const doc = 'Start here.\n\n' + 'Middle paragraph.\n\n'.repeat(64) + '| A | B |\n|---|---|\n| foo | bar |'
    const start = open(doc)
    const word = start.update({ changes: { from: 3, insert: 'x' } })
    expect(syntaxTree(word.state).children.at(-1)).toBe(syntaxTree(start).children.at(-1))
    const pos = doc.indexOf('foo') + 2
    const cell = word.state.update({ changes: { from: pos, insert: 'z' } })
    expect(syntaxTree(cell.state).children[0]).toBe(syntaxTree(word.state).children[0])
    const multi = cell.state.update({ changes: [{ from: 1, insert: 'y' }, { from: pos, insert: 'x' }] })
    const fence = multi.state.update({ changes: { from: 0, insert: '~~~\n' } })
    const revision = blockRevision(syntaxTree(start))
    expect(blockRevision(syntaxTree(word.state))).toBe(revision)
    expect(blockRevision(syntaxTree(cell.state))).toBe(revision)
    expect(blockRevision(syntaxTree(multi.state))).not.toBe(revision)
    expect(blockRevision(syntaxTree(fence.state))).not.toBe(revision)
    for (const tr of [word, cell, multi, fence]) {
      expect(syntax(parsed(tr.state))).toEqual(syntax(open(tr.newDoc.toString())))
    }
  })
})

describe('Properties with a byte order mark', () => {
  it.each(['\n', '\r\n'])('keeps source offsets and the original prefix with %j', eol => {
    const prefix = '\uFEFF'
    const body = ['# Title', '', 'Body'.repeat(100)].join(eol)
    const source = [prefix + '---', 'stage: draft', '---', body].join(eol)
    let state = open(source)
    for (const insert of ['X', 'Y']) {
      const { header, rows } = state.field(propertySession)
      expect(header?.start).toBe(1)
      expect(rows?.[0].property.name).toBe('stage')
      expect(syntaxTree(state).resolve(source.indexOf('#') + 2).name).toBe('ATXHeading1')
      state = parsed(state.update({ changes: { from: state.doc.length, insert } }).state)
      expect(syntax(state)).toEqual(syntax(open(state.sliceDoc())))
    }
    const { header, rows } = state.field(propertySession)
    const row = rows?.[0]?.property
    if (!header || !row || row.type === 'yaml') throw new Error('Expected editable property')
    const changes = propertyEdits(header).remove(row)
    const removed = state.update({ changes, userEvent: 'input.format.properties' })
    expect(removed.newDoc.toString()).toBe(prefix + body + 'XY')
  })
})
