import { splitWikilink } from '@classy/contracts/link-target'
import { syntaxTree } from '@codemirror/language'
import { Prec, type EditorState } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { canEdit, isBlockedContext } from './helpers'
import { inlineMark } from './inline-format'
import { referenceHref } from './references'
import { tablePosition } from './tables'

function linkAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  if (!line.text.includes('[') || isBlockedContext(state, pos)) return
  for (const match of line.text.matchAll(/(?<![!\\])\[\[([^\[\]]+)\]\]/g)) {
    const from = line.from + match.index
    const to = from + match[0].length
    if (pos <= from || pos >= to) continue
    const { target, alias } = splitWikilink(match[1])
    if (!target || alias === '') continue
    const open = '[[' + target + '|'
    return { from, to, start: from + (alias ? open.length : 2), end: to - 2, open, close: ']]', alias: !alias }
  }
  let node = syntaxTree(state).resolveInner(pos, -1)
  while (node.parent && node.name !== 'Link') node = node.parent
  if (node.name !== 'Link' || node.from < line.from || node.to > line.to) return
  const mark = inlineMark(state, node)
  if (!mark || mark.from !== node.from || pos < mark.start || pos > mark.end) return
  const label = node.getChild('LinkLabel')
  const direct = node.getChild('URL')
  if (!direct && !referenceHref(state, node)) return
  const close = direct || (label && label.to > label.from + 2)
    ? state.sliceDoc(mark.end, node.to) : '][' + state.sliceDoc(mark.start, mark.end) + ']'
  return { from: node.from, to: node.to, start: mark.start, end: mark.end, open: '[', close, alias: false }
}

function breakLink(view: EditorView) {
  const { state } = view
  const { main, ranges } = state.selection
  if (!main.empty || ranges.length !== 1 || !canEdit(state) || tablePosition(state)) return false
  const link = linkAt(state, main.head)
  if (!link) return false
  const { from, to, start, end, open, close } = link
  const pos = main.head
  let closing = ''
  let opening = ''
  let node = syntaxTree(state).resolveInner(pos, -1)
  while (node.parent && node.from >= start && node.to <= end) {
    const mark = inlineMark(state, node)
    if (mark && mark.start < pos && pos < mark.end) {
      closing += state.sliceDoc(mark.end, mark.to)
      opening = state.sliceDoc(mark.from, mark.start) + opening
    }
    node = node.parent
  }
  const edge = pos <= start || pos >= end
  const at = pos <= start ? from : pos >= end ? to : pos
  const insert = edge ? '\n' : closing + close + '\n' + open + opening
  const prefix = !edge && link.alias ? open.slice(2) : ''
  view.dispatch({
    changes: [{ from: start, insert: prefix }, { from: at, insert }],
    selection: { anchor: at + insert.length + prefix.length },
    scrollIntoView: true, userEvent: 'input.type',
  })
  return true
}

function dividerKey(view: EditorView, key: string) {
  const { state } = view
  const { main, ranges } = state.selection
  if (ranges.length !== 1) return false
  const { doc } = state
  const line = doc.lineAt(main.from)
  const forward = ['ArrowDown', 'ArrowRight', 'Delete'].includes(key)
  const remove = key === 'Backspace' || key === 'Delete'
  const end = line.to - Number(line.text.endsWith('\r'))
  if (remove && !canEdit(state)) return false
  if (main.empty) {
    if (key === 'Enter') return false
    if (!['ArrowDown', 'ArrowUp'].includes(key) && main.head !== (forward ? end : line.from)) return false
    const index = line.number + (forward ? 1 : -1)
    if (index < 1 || index > doc.lines) return false
    const target = doc.line(index)
    const node = syntaxTree(state).resolve(target.from, 1)
    if (node.name !== 'HorizontalRule') return false
    view.dispatch({ selection: { anchor: node.from, head: node.to - Number(state.sliceDoc(node.to - 1, node.to) === '\r') }, userEvent: 'select.divider', scrollIntoView: true })
    return true
  }
  const node = syntaxTree(state).resolve(main.from, 1)
  if (node.name !== 'HorizontalRule' || main.from !== node.from || main.to !== end) return false
  if (remove) {
    const to = Math.min(doc.length, line.to + 1)
    view.dispatch({ changes: { from: line.from, to }, selection: { anchor: line.from }, userEvent: 'delete' })
  } else if (key === 'Enter') {
    if (!canEdit(state)) return false
    view.dispatch({ changes: { from: end, insert: '\n' }, selection: { anchor: end + 1 }, userEvent: 'input.type' })
  } else {
    const previous = line.number > 1 ? doc.line(line.number - 1) : undefined
    const anchor = forward ? Math.min(doc.length, line.to + 1)
      : previous ? previous.to - Number(previous.text.endsWith('\r')) : 0
    view.dispatch({ selection: { anchor }, scrollIntoView: true })
  }
  return true
}

export const visualKeys = Prec.highest(keymap.of([
  { key: 'Enter', run: breakLink },
  ...['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', 'Delete', 'Backspace'].map(key => ({
    key, run: (view: EditorView) => dividerKey(view, key),
  })),
]))
