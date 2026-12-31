import { EditorState, type ChangeSpec, type Line, type Text } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view'
import { ySyncAnnotation } from '@/vendor/y-codemirror-next/y-sync'

// A retained carriage return counts in Y.Text offsets, but lies outside the editable line.
export function lineEnd(line: Line) {
  return line.to - Number(line.text.endsWith('\r'))
}

function windowsLine(doc: Text, number: number) {
  return number > 0 && number < doc.lines && doc.line(number).text.endsWith('\r')
}

export function lineBreakAt(doc: Text, number: number) {
  return windowsLine(doc, Math.min(number, doc.lines - 1)) ? '\r\n' : '\n'
}

function breaks(view: EditorView) {
  const hidden = []
  const atomic = []
  const { doc } = view.state
  const last = doc.lineAt(view.viewport.to).number
  for (let n = doc.lineAt(view.viewport.from).number; n <= last; n++) {
    if (!windowsLine(doc, n)) continue
    const end = doc.line(n).to
    hidden.push(Decoration.replace({}).range(end - 1, end))
    atomic.push(Decoration.mark({}).range(end - 1, end + 1))
  }
  return { decorations: Decoration.set(hidden), atomic: Decoration.set(atomic) }
}

const boundaries = ViewPlugin.define(view => ({
  ...breaks(view),
  update(update) {
    if (update.docChanged || update.viewportChanged) Object.assign(this, breaks(update.view))
  },
}), {
  decorations: plugin => plugin.decorations,
  provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.atomic ?? Decoration.none),
})

// CodeMirror counts each line break as one position. Retain CR as a hidden
// character so comments, selections and Y.Text share UTF-16 offsets.
export const preserveLineEndings = [
  EditorState.lineSeparator.of('\n'),
  boundaries,
  EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || tr.annotation(ySyncAnnotation)) return tr
    const doc = tr.startState.doc
    const fixes: ChangeSpec[] = []
    tr.changes.iterChanges((from, to, start, end, inserted) => {
      const line = doc.lineAt(from)
      const crlf = lineBreakAt(doc, line.number) === '\r\n'
      if (from === line.to && windowsLine(doc, line.number)) {
        // A command can address the middle of CRLF even with atomic cursor motion.
        fixes.push({ from: start - 1, to: start })
        if (from === to) fixes.push({ from: end, insert: '\r' })
      }
      if (to > from && to < doc.length && doc.sliceString(to - 1, to + 1) === '\r\n') {
        if (from === to - 1 && inserted.length === 0) fixes.push({ from: end, to: end + 1 })
        else fixes.push({ from: end, insert: '\r' })
      }
      if (!crlf || inserted.lines === 1) return
      for (let n = 1; n < inserted.lines; n++) {
        const part = inserted.line(n)
        if (!part.text.endsWith('\r')) fixes.push({ from: start + part.to, insert: '\r' })
      }
    })
    return fixes.length ? [tr, { changes: fixes, sequential: true }] : tr
  }),
]
