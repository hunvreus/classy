import { canEdit } from '@/lib/editor/helpers'
import { syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'

// Read actual Markdown nodes so identical text inside a code block stays editable.
function prefix(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (!/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])/.test(line.text)) return null
  let start = line.from
  let end = line.from
  let kind = ''
  let task: number | undefined
  let closing: number | undefined
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.from < line.from || node.from > line.to) return
      if (!['ListMark', 'TaskMarker', 'QuoteMark', 'HeaderMark'].includes(node.name)) return
      if (node.name === 'HeaderMark' && !node.node.parent?.name.startsWith('ATXHeading')) return
      if (node.name === 'HeaderMark' && node.from !== node.node.parent?.from) {
        closing = node.from
        return
      }
      if (node.from < end || /\S/.test(state.sliceDoc(end, node.from))) return
      if (node.name === 'TaskMarker') task = node.from
      else start = end
      kind = node.name
      end = node.to
      if (kind === 'ListMark') end += state.sliceDoc(end, line.to).match(/^[ \t]*/)?.[0].length ?? 0
      else if (state.sliceDoc(end, end + 1) === ' ') end++
    },
  })
  return kind ? { start, end, kind, line, closing, task } : null
}

export function toggleTask(view: EditorView, marker?: number) {
  const { state } = view
  if (!canEdit(state) || (marker === undefined && state.selection.ranges.length !== 1)) return false
  const from = marker ?? prefix(state, state.selection.main.head)?.task
  if (from === undefined || !/^\[[ xX]\]$/.test(state.sliceDoc(from, from + 3))) return false
  const insert = state.sliceDoc(from + 1, from + 2) === ' ' ? 'x' : ' '
  view.dispatch({ changes: { from: from + 1, to: from + 2, insert }, userEvent: 'input.format' })
  return true
}

function editStart(view: EditorView, enter: boolean) {
  const { state } = view
  const { main, ranges } = state.selection
  if (!canEdit(state) || ranges.length !== 1 || !main.empty) return false
  const block = prefix(state, main.head)
  if (!block) {
    if (enter || main.head !== state.doc.lineAt(main.head).from) return false
    const heading = syntaxTree(state).resolve(main.head, 1)
    if (!heading.name.startsWith('SetextHeading')) return false
    const underline = heading.getChild('HeaderMark')
    if (!underline) return false
    const previous = state.doc.lineAt(underline.from - 1)
    const from = previous.to - Number(previous.text.endsWith('\r'))
    view.dispatch({ changes: { from, to: underline.to }, userEvent: 'delete.backward' })
    return true
  }
  const { start, end, kind, line, closing } = block
  if (enter) {
    if (kind === 'HeaderMark') return false
    if (line.text.slice(end - line.from).trim()) {
      if (kind !== 'TaskMarker' || main.head < end) return false
      // The Markdown command copies blank lines even from a separate group of bullets.
      const marker = state.sliceDoc(line.from, end).replace(/\[[xX]\]( *)$/, '[ ]$1')
      const insert = '\n' + marker
      view.dispatch({
        changes: { from: main.head, insert },
        selection: { anchor: main.head + insert.length },
        scrollIntoView: true,
        userEvent: 'input.type',
      })
      return true
    }
  } else if (main.head > end) return false
  const changes = [{ from: start, to: end }]
  if (closing !== undefined && kind === 'HeaderMark') {
    const space = Number(state.sliceDoc(closing - 1, closing) === ' ')
    changes.push({ from: Math.max(end, closing - space), to: line.to - Number(line.text.endsWith('\r')) })
  }
  view.dispatch({
    changes,
    selection: { anchor: start },
    userEvent: 'delete.backward',
  })
  return true
}

// Home can land inside opening emphasis marks. Keep them around the title
// and put the new heading prefix before them, replacing any existing level.
const changeHeadingLevel = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || !text.endsWith(' ') || view.composing) return false
  const { state } = view
  if (text === ' ' && (!from || state.sliceDoc(from - 1, from) !== '#')) return false
  if (!canEdit(state) || state.selection.ranges.length !== 1) return false
  const block = prefix(state, from)
  const start = block?.end ?? state.doc.lineAt(from).from
  let visible = start
  while (visible < from) {
    const mark = syntaxTree(state).resolveInner(visible, 1)
    if (mark.name !== 'EmphasisMark' && mark.name !== 'StrikethroughMark') break
    if (mark.parent?.from !== visible || mark.from !== visible) break
    visible = mark.to
  }
  const replace = block?.kind === 'HeaderMark' ? block.start : start
  if (replace === visible || from < visible || from - visible > 6) return false
  const marker = state.sliceDoc(visible, from) + text
  if (!/^#{1,6} $/.test(marker)) return false
  const insert = marker + state.sliceDoc(start, visible)
  view.dispatch({
    changes: { from: replace, to, insert },
    selection: { anchor: replace + insert.length },
    userEvent: 'input.type',
  })
  return true
})

export const liveBlocks = [
  changeHeadingLevel,
  Prec.highest(
    keymap.of([
      {
        key: 'ArrowLeft',
        run: (view) => {
          const { state } = view
          const { main, ranges } = state.selection
          if (!main.empty || ranges.length !== 1) return false
          const block = prefix(state, main.head)
          if (!block || main.head !== block.end || block.line.number === 1) return false
          const previous = state.doc.line(block.line.number - 1)
          view.dispatch({
            selection: { anchor: previous.to - Number(previous.text.endsWith('\r')) },
            scrollIntoView: true,
            userEvent: 'select',
          })
          return true
        },
      },
      { key: 'Backspace', run: (view) => editStart(view, false) },
      { key: 'Enter', run: (view) => editStart(view, true) },
    ]),
  ),
  // Home, clicks and vertical movement can otherwise put the caret before an
  // invisible marker. Keep range selections in the original Markdown coordinates.
  EditorState.transactionFilter.of((tr) => {
    if (!tr.selection || tr.selection.ranges.length !== 1 || !tr.selection.main.empty) return tr
    const head = tr.selection.main.head
    if (tr.docChanged && tr.isUserEvent('input.type')) return tr
    const block = prefix(tr.state, head)
    if (!block || head >= block.end) return tr
    return [tr, { selection: EditorSelection.cursor(block.end), sequential: true }]
  }),
]
