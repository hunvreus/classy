// @vitest-environment jsdom
import '../fixtures/editor'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished } from 'vitest'
import * as Y from 'yjs'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { pendingEdits, recoverEdits } from '@/lib/collab/checkpoint'
import { insertFootnote } from '@/lib/editor/footnotes'
import { livePreview } from '@/lib/editor/live-preview'
import { references } from '@/lib/editor/references'
import { classyCollab } from '@/vendor/y-codemirror-next/classy-collab'
import { redo, undo } from '@/vendor/y-codemirror-next/y-undomanager'

// Hold all updates until both people have edited the same starting document.
function pair(source: string, visual = true) {
  const [a, b] = [new Y.Doc(), new Y.Doc()].sort((x, y) => x.clientID - y.clientID)
  a.getText('content').insert(0, source)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  function open(doc: Y.Doc) {
    const text = doc.getText('content')
    const view = new EditorView({
      parent: document.body, doc: source, extensions: [markdownEditor, visual ? livePreview() : [], classyCollab(text, null)],
    })
    onTestFinished(() => { view.destroy(); doc.destroy() })
    return view
  }
  const alice = open(a)
  const bob = open(b)
  function sync() {
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(alice.state.sliceDoc()).toBe(bob.state.sliceDoc())
    expect(alice.state.sliceDoc()).toBe(a.getText('content').toString())
    expect(bob.state.sliceDoc()).toBe(b.getText('content').toString())
    return alice.state.sliceDoc()
  }
  return { alice, bob, sync, doc: a }
}

function type(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' })
}

it('merges edits to a definition and undoes only the local text', () => {
  const source = 'Here[^a].\n\n[^a]: Original'
  const { alice, bob, sync } = pair(source)
  for (const view of [alice, bob]) view.dom.querySelector<HTMLButtonElement>('.cm-footnote')!.click()
  type(alice, 'First ')
  bob.dispatch({ selection: { anchor: source.length } })
  type(bob, ' last')
  expect(sync()).toBe(source.replace('Original', 'First Original last'))
  undo(alice)
  expect(sync()).toBe(source + ' last')
})

it('a peer can cite a footnote while its only reference is being deleted', () => {
  const source = 'A[^trail]. B.\n\n[^trail]: Summit'
  const { alice, bob, sync } = pair(source)
  alice.dispatch({ changes: { from: 1, to: source.indexOf('.') }, userEvent: 'delete.backward' })
  bob.dispatch({ selection: { anchor: source.indexOf('B.') + 1 } })
  type(bob, '[^')
  type(bob, 'tr')
  bob.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  expect(sync()).toBe('A. B[^trail].\n\n[^trail]: Summit')
  expect(references(alice.state).notes.get('trail')?.uses).toEqual([4])
})

it.each(['', '\n', '\n\n', '\r\n\r\n'])('keeps concurrent definitions distinct and editable when the note ends with %j', ending => {
  const { alice, bob, sync } = pair('North. South.' + ending)
  insertFootnote(alice, 5)
  type(alice, 'First')
  insertFootnote(bob, 12)
  type(bob, 'Second')
  const lines = sync().split(/\r?\n/).filter(Boolean)
  expect(lines[0]).toBe('North[^1]. South[^1].')
  expect(lines.slice(1).sort()).toEqual(['[^1]: First', '[^1]: Second'])
  for (const view of [alice, bob]) {
    expect(view.dom.querySelector('.cm-footnote, .cm-footnote-return')).toBeNull()
    expect(references(view.state).notes.size).toBe(0)
  }
})

// Yjs orders concurrent inserts at the same offset by client ID.
it.each(['', '\n', '\n\n', '\r\n', '\r\n\r\n'])('keeps concurrent prose and subsequent typing above an appended definition after %j', ending => {
  for (const reverse of [false, true]) {
    const eol = ending.startsWith('\r') ? '\r\n' : '\n'
    const source = 'A' + eol + eol + 'B' + ending
    const { alice, bob, sync } = pair(source)
    const [writer, author] = reverse ? [alice, bob] : [bob, alice]
    writer.dispatch({ selection: { anchor: source.length } })
    type(writer, 'C')
    insertFootnote(author, 1)
    type(author, 'First')
    const prose = source.replace('A', 'A[^1]') + 'C'
    const definition = (ending ? eol : eol + eol) + '[^1]: First' + (ending ? eol : '')
    expect(sync()).toBe(prose + definition)
    expect(writer.state.selection.main.head).toBe(prose.length)
    type(writer, 'D')
    type(author, ' note')
    expect(sync()).toBe(prose + 'D' + definition.replace('First', 'First note'))
  }
})

it('keeps both the final slash citation and concurrent prose before the definition', () => {
  for (const reverse of [false, true]) {
    const source = 'Body.\n\n'
    const { alice, bob, sync } = pair(source)
    const [slash, writer] = reverse ? [alice, bob] : [bob, alice]
    for (const view of [slash, writer]) view.dispatch({ selection: { anchor: source.length } })
    type(slash, '/footnote')
    insertFootnote(slash, source.length, slash.state.doc.length)
    type(slash, 'One')
    type(writer, 'Closing')
    const merged = sync()
    expect(merged).toMatch(/^Body\.\n\n(?:Closing\[\^1\]|\[\^1\]Closing)\n\n\[\^1\]: One$/)
    expect(writer.state.selection.main.head).toBe(merged.indexOf('Closing') + 7)
  }
})

it('replays one shared insertion and later typing from a saved offline draft', () => {
  const source = 'Here.\r\n'
  const { doc, alice, bob, sync } = pair(source)
  const first = pendingEdits(Y.encodeStateAsUpdate(doc))
  const user = doc.clientID
  const edits: Uint8Array[] = []
  doc.on('update', (update, _origin, _doc, tr) => { if (tr.local) edits.push(update) })
  insertFootnote(alice, 4)
  expect(edits).toHaveLength(1)
  type(alice, 'First')
  const expected = 'Here[^1].\r\n\r\n[^1]: First\r\n'
  const pending = edits.reduce<string>((previous, update) => pendingEdits(update, previous), '')
  expect(doc.clientID).toBe(user)
  expect(recoverEdits(first, pending, source)).toEqual({ text: expected, delivered: false })
  expect(sync()).toBe(expected)
  const snapshot = pendingEdits(Y.encodeStateAsUpdate(doc))
  expect(recoverEdits(snapshot, pending, expected)).toEqual({ text: expected, delivered: true })
  bob.dispatch({ selection: { anchor: 4 } })
  insertFootnote(bob)
  type(bob, 'Second')
  const next = sync()
  expect(next).toBe(expected.replace('Here', 'Here[^2]') + '\r\n[^2]: Second\r\n')
  const reopened = new Y.Doc()
  Y.applyUpdateV2(reopened, Y.encodeStateAsUpdateV2(doc))
  expect(reopened.getText('content').toString()).toBe(next)
  reopened.destroy()
})

it.each(['\n', '\r\n'])('keeps a slash citation in the last paragraph when a peer adds a definition (%j)', eol => {
  for (const reverse of [false, true]) {
    const source = 'Body.' + eol + eol
    const { alice, bob, sync } = pair(source)
    const [slash, shortcut] = reverse ? [alice, bob] : [bob, alice]
    slash.dispatch({ selection: { anchor: source.length } })
    type(slash, '/footnote')
    insertFootnote(slash, source.length, slash.state.doc.length)
    type(slash, 'One')
    insertFootnote(shortcut, 4)
    type(shortcut, 'Other')
    const lines = sync().split(eol).filter(Boolean)
    expect(lines.slice(0, 2)).toEqual(['Body[^1].', '[^1]'])
    expect(lines.slice(2).sort()).toEqual(['[^1]: One', '[^1]: Other'])
    expect(references(alice.state).notes.size).toBe(0)
  }
})

it.each(['', '\n\n', '\r\n\r\n'])('keeps distinct definitions when one citation lands at EOF after %j', ending => {
  for (const endFirst of [true, false]) {
    const source = 'North. South.' + ending
    const { alice, bob, sync } = pair(source)
    insertFootnote(alice, endFirst ? source.length : 5)
    insertFootnote(bob, endFirst ? 5 : source.length)
    sync()
    type(alice, 'First')
    type(bob, 'Second')
    const merged = sync()
    expect(merged.startsWith('North[^1]. South.' + ending + '[^1]')).toBe(true)
    expect(merged.match(/\[\^1\]/g)).toHaveLength(4)
    expect(merged).toMatch(/^\[\^1\]: First/m)
    expect(merged).toMatch(/^\[\^1\]: Second/m)
    expect(references(alice.state).notes.size).toBe(0)
    expect(references(bob.state).notes.size).toBe(0)
  }
})

it.each([true, false])('undo keeps a definition once a peer uses it, Visual = %s', visual => {
  for (const [cite, explain] of [[true, true], [true, false], [false, true], [false, false]]) {
    const source = 'North. South.'
    const { alice, bob, sync } = pair(source, visual)
    insertFootnote(alice, 5)
    const initial = sync()
    if (explain) {
      bob.dispatch({ selection: { anchor: initial.length } })
      type(bob, 'Site visit')
    }
    if (cite) {
      bob.dispatch({ selection: { anchor: initial.indexOf('South') + 5 } })
      type(bob, '[^1]')
    }
    const written = sync()
    const expected = cite || explain ? written.replace('North[^1]', 'North') : source
    for (let i = 0; i < 2; i++) {
      undo(alice)
      expect(sync()).toBe(expected)
      redo(alice)
      expect(sync()).toBe(written)
    }
  }
})

it.each(['', '\n', '\r\n'])('protects peer text in a redone definition, including its final newline (%j)', ending => {
  const source = 'Body.' + ending
  const { alice, bob, sync } = pair(source)
  insertFootnote(alice, source.length)
  const inserted = sync()
  undo(alice)
  expect(sync()).toBe(source)
  redo(alice)
  expect(sync()).toBe(inserted)
  bob.dispatch({ selection: { anchor: inserted.indexOf(': ') + 2 } })
  type(bob, 'Shared')
  const written = sync()
  undo(alice)
  expect(sync()).toBe(written.replace('[^1]', ''))
  redo(alice)
  expect(sync()).toBe(written)
})

it('protects a peer replacement when undo skips the typing that was already removed', () => {
  const { alice, bob, sync } = pair('Here.')
  insertFootnote(alice, 4)
  type(alice, 'Draft')
  const written = sync()
  bob.dispatch({ selection: { anchor: written.indexOf('Draft'), head: written.length } })
  type(bob, 'Reviewed')
  sync()
  undo(alice)
  expect(sync()).toBe('Here.\n\n[^1]: Reviewed')
})

it('keeps the definition when a peer moves the only citation', () => {
  const { alice, bob, sync } = pair('Here. There.')
  insertFootnote(alice, 4)
  const written = sync()
  bob.dispatch({ changes: [{ from: 4, to: 8 }, { from: written.indexOf('There.') + 5, insert: '[^1]' }] })
  const moved = sync()
  undo(alice)
  expect(sync()).toBe(moved)
})

it('keeps both peer explanations when undo skips a moved citation', () => {
  const { alice, bob, sync } = pair('Here. There. End.')
  insertFootnote(alice, 4)
  insertFootnote(alice, alice.state.sliceDoc().indexOf('There.') + 5)
  const written = sync()
  const from = written.indexOf('[^2]')
  bob.dispatch({ changes: [
    { from, to: from + 4 },
    { from: written.indexOf('End.') + 3, insert: '[^2]' },
    { from: written.indexOf(': ') + 2, insert: 'First' },
    { from: written.length, insert: 'Second' },
  ] })
  const moved = sync()
  undo(alice)
  expect(sync()).toBe(moved.replace('Here[^1]', 'Here'))
})
