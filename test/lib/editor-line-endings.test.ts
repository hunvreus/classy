import { EditorState } from '@codemirror/state'
import { expect, it } from 'vitest'
import { preserveLineEndings } from '@/lib/editor/line-endings'

function editor(doc: string) {
  return EditorState.create({ doc, extensions: preserveLineEndings })
}

it('retains mixed endings and handles multiple changes in original Y.Text coordinates', () => {
  const source = 'A\r\nB\nC\r\nD'
  const state = editor(source)
  expect(state.doc.toString()).toBe(source)
  const next = state.update({ changes: [
    { from: 1, insert: '\n1' },
    { from: 4, insert: '\n2' },
    { from: 6, insert: '\r\n3' },
  ] })
  expect(next.newDoc.toString()).toBe('A\r\n1\r\nB\n2\nC\r\n3\r\nD')
})

it('keeps adjacent lines separate when a command replaces a line through its carriage return', () => {
  const state = editor('First\r\nSecond')
  const change = { from: 0, to: state.doc.line(1).to, insert: 'New' }
  expect(state.update({ changes: change }).newDoc.toString()).toBe('New\r\nSecond')
})

it('leaves Unix newlines alone when editing ordinary Markdown', () => {
  const state = editor('a\nb')
  expect(state.update({ changes: { from: 1, insert: '\nc' } }).newDoc.toString()).toBe('a\nc\nb')
})
