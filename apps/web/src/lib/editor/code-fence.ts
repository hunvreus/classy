import { lineEnd } from './line-endings'
import { insertMathBlock } from './math'
import { shortcuts } from './shortcuts'
import { adjacentLine, canEdit, fenceMark, visualMode } from './helpers'
import { LanguageDescription, syntaxTree } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, WidgetType } from '@codemirror/view'
import { ChevronDown } from '@/components/icons'
import { editorIcon } from './icon'
import { buttonVariants } from '@/components/ui/button'
import { requestInline } from './inline-actions'

function openingFence(state: EditorState, at: number) {
  let node = syntaxTree(state).resolve(at, -1)
  while (node.parent && node.name !== 'FencedCode') node = node.parent
  return node.name === 'FencedCode' && node.from === at - 3 ? node : null
}

// Fence lines provide padding in Visual. Skip them even when CodeMirror lands
// exactly at the edge of a replacement, where atomic ranges allow a caret.
export const visualFenceNavigation = EditorState.transactionFilter.of(tr => {
  if (tr.docChanged || !tr.selection || tr.selection.ranges.length !== 1) return tr
  const { main } = tr.selection
  const state = tr.startState
  if (!main.empty) return tr
  const fence = state.doc.lineAt(main.head)
  if (!fenceMark(state, fence)) return tr

  const previous = state.selection.main.head
  const forward = main.head >= previous
  // At a document boundary, clamp to the nearest visible line inside the block.
  for (const direction of [forward, !forward]) {
    const line = adjacentLine(state, fence, direction)
    if (!line) continue
    const end = lineEnd(line)
    let head = direction ? line.from : end
    if (direction === forward && main.goalColumn != null) {
      head = Math.min(line.from + previous - state.doc.lineAt(previous).from, end)
    }
    const selection = EditorSelection.cursor(head, 0, undefined, main.goalColumn)
    return [tr, { selection, sequential: true }]
  }
  return tr
})

// Hidden fences must stay paired when editing the edges of a Visual code block.
function editFence(view: EditorView, key: 'Backspace' | 'Delete' | 'Enter' | 'Mod-Enter' | 'Shift-Enter') {
  const { state } = view
  const { main, ranges } = state.selection
  if (!canEdit(state) || !main.empty || ranges.length !== 1) return false
  const { doc } = state
  const line = doc.lineAt(main.head)
  const end = lineEnd(line)
  if (key === 'Backspace' && main.head !== line.from) return false
  if (key === 'Delete' && main.head !== end) return false
  if (key === 'Enter' && line.text.trim()) return false

  // Joining prose to a closing fence would expose the hidden padding line or
  // turn the following paragraph into code. Only remove an empty paragraph.
  if (key === 'Backspace' && line.number > 2) {
    const previous = doc.line(line.number - 1)
    const closeEnd = lineEnd(previous)
    const close = fenceMark(state, previous)
    const fence = close?.parent
    if (close && fence && close.from === fence.lastChild?.from && doc.lineAt(fence.from).number < previous.number - 1) {
      const last = doc.line(previous.number - 1)
      const anchor = lineEnd(last)
      const empty = line.from === end
      view.dispatch({
        changes: empty ? { from: closeEnd, to: line.from } : undefined,
        selection: { anchor },
        userEvent: empty ? 'delete.backward' : 'select',
        scrollIntoView: true,
      })
      return true
    }
  }

  let block = syntaxTree(state).resolve(line.from, 1)
  while (block.parent && block.name !== 'FencedCode') block = block.parent
  const mark = block.lastChild
  if (block.name !== 'FencedCode' || mark?.name !== 'CodeMark' || mark.from === block.from) return false
  const open = doc.lineAt(block.from)
  const close = doc.lineAt(mark.from)
  if (line.number <= open.number || line.number >= close.number) return false

  if (key === 'Shift-Enter') {
    view.dispatch({ ...state.replaceSelection('\n'), userEvent: 'input', scrollIntoView: true })
    return true
  }

  const first = doc.line(open.number + 1)
  const last = doc.line(close.number - 1)
  const lastEnd = lineEnd(last)
  const closeEnd = lineEnd(close)
  if (key === 'Backspace' || key === 'Delete') {
    if (main.head !== (key === 'Backspace' ? first.from : lastEnd)) return false
    // A quoted body already has its own prefix. Remove the opening line's
    // prefix with the fence so that unwrapping does not nest the quote.
    const from = block.parent?.name === 'Blockquote' ? open.from : block.from
    view.dispatch({
      changes: [{ from, to: first.from }, { from: lastEnd, to: closeEnd }],
      selection: { anchor: from + main.head - first.from },
      userEvent: 'delete',
      scrollIntoView: true,
    })
    return true
  }

  const trim = key === 'Enter'
  if (trim && (line.number !== last.number || first.number === last.number)) return false
  if (trim && !doc.sliceString(first.from, lastEnd).trim()) {
    view.dispatch({
      changes: { from: block.from, to: closeEnd },
      selection: { anchor: block.from },
      userEvent: 'delete',
      scrollIntoView: true,
    })
    return true
  }
  const changes = state.changes([
    ...(trim ? [{ from: last.from, to: close.from }] : []),
    { from: closeEnd, insert: '\n' },
  ])
  view.dispatch({
    changes,
    selection: { anchor: changes.mapPos(closeEnd, 1) },
    userEvent: 'input',
    scrollIntoView: true,
  })
  return true
}

export const visualFenceKeys = Prec.highest(keymap.of([
  { key: 'Backspace', run: view => editFence(view, 'Backspace') },
  { key: 'Delete', run: view => editFence(view, 'Delete') },
  { key: 'Enter', run: view => editFence(view, 'Enter') },
  { key: 'Shift-Enter', run: view => editFence(view, 'Shift-Enter') },
  { key: shortcuts.exit.key, run: view => editFence(view, shortcuts.exit.key) },
]))

export const completeFence = [
  EditorState.transactionFilter.of((tr) => {
    if (!tr.isUserEvent('input.type') || !tr.docChanged || tr.newSelection.ranges.length !== 1) return tr
    const { head } = tr.newSelection.main
    const line = tr.newDoc.lineAt(head)
    const match = /^( {0,3})(```|\$\$)\r?$/.exec(line.text)
    if (!match || head !== lineEnd(line) || !canEdit(tr.startState)) return tr
    const [, indent, marker] = match
    const visual = tr.state.facet(visualMode)
    const math = marker === '$$'
    // A later fence may belong to an existing block. Never borrow it for a new one.
    if (math) {
      const node = syntaxTree(tr.state).resolve(head, -1)
      const from = head - marker.length
      if (node.name !== 'Paragraph' && !(node.name === 'DisplayMath' && node.from === from)) return tr
      if (visual) return [tr, {
        changes: { from, to: head },
        selection: { anchor: from },
        effects: insertMathBlock(from),
        sequential: true,
      }]
    } else if (!openingFence(tr.state, head)) return tr
    return [
      tr,
      {
        changes: { from: head, insert: '\n' + indent + '\n' + indent + marker },
        selection: { anchor: visual || math ? head + 1 + indent.length : head },
        sequential: true,
      },
    ]
  }),
  Prec.highest(
    keymap.of([
      {
        key: 'Enter',
        run(view) {
          const { state } = view
          const { main, ranges } = state.selection
          if (!main.empty || ranges.length !== 1 || !canEdit(view.state)) return false
          const line = state.doc.lineAt(main.head)
          const indent = /^([ ]{0,3})```[^`]*$/.exec(line.text)?.[1]
          if (
            indent == null ||
            line.number + 2 > state.doc.lines ||
            main.head !== lineEnd(line)
          )
            return false
          const next = state.doc.line(line.number + 1)
          if (
            next.text.trim() ||
            state.doc.line(line.number + 2).text.trim() !== '```' ||
            !openingFence(state, line.from + indent.length + 3)
          )
            return false
          view.dispatch({
            selection: { anchor: lineEnd(next) },
            scrollIntoView: true,
          })
          return true
        },
      },
    ]),
  ),
]

export class CodeLanguage extends WidgetType {
  constructor(
    readonly source: string,
    readonly writable: boolean,
  ) {
    super()
  }
  eq(other: CodeLanguage) {
    return this.source === other.source && this.writable === other.writable
  }
  toDOM(view: EditorView) {
    const button = document.createElement('button')
    const [, prefix, language] = /^([`~]+[ \t]*)(\S*)/.exec(this.source)!
    const label = language
      ? LanguageDescription.matchLanguageName(languages, language)?.name || language
      : 'Plain text'
    button.type = 'button'
    button.className = buttonVariants({ variant: 'ghost', size: 'xs' }) + ' cm-code-language'
    button.disabled = !this.writable
    button.setAttribute('aria-label', 'Code language, ' + label)
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-expanded', 'false')
    const text = document.createElement('span')
    text.className = 'truncate'
    text.textContent = label
    button.append(text)
    if (this.writable) {
      const arrow = editorIcon(ChevronDown)
      arrow.dataset.icon = 'inline-end'
      button.append(arrow)
    }
    button.onmousedown = (e) => e.preventDefault()
    button.onkeydown = (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      if (!event.repeat) button.click()
    }
    button.onclick = () => {
      if (!canEdit(view.state)) return
      const from = view.posAtDOM(button) + prefix.length
      requestInline(view, { kind: 'language', label, from, to: from + language.length, anchor: button })
    }
    return button
  }
}
