import { syntaxTree } from '@codemirror/language'
import { Prec, StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { markers as INLINE_MARKERS } from './inline-format'
import { canEdit, isBlockedContext } from './helpers'

// A shortcut on an empty selection must not publish empty delimiters to collaborators.
type Format = 'italic' | 'bold' | 'strike'
type Pending = { markers: string[]; gap: number }
const setPending = StateEffect.define<Pending>()
const pending = StateField.define<Pending>({
  create: () => ({ markers: [], gap: 0 }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPending)) return effect.value
    return tr.selection || tr.docChanged ? { markers: [], gap: 0 } : value
  },
})

export function hasVisualEmphasis(state: EditorState) {
  return state.field(pending, false) !== undefined
}

export function hasPendingEmphasis(state: EditorState) {
  return !!state.field(pending, false)?.markers.length
}

function closingMarks(state: EditorState, at: number) {
  const markers: string[] = []
  let end = at
  for (;;) {
    const node = syntaxTree(state).resolveInner(end, 1)
    if ((node.name !== 'EmphasisMark' && node.name !== 'StrikethroughMark') || node.from !== end || node.parent?.to !== node.to) break
    markers.push(state.sliceDoc(end, node.to))
    end = node.to
  }
  return markers
}

function caret(view: EditorView) {
  const { main, ranges } = view.state.selection
  return main.empty && ranges.length === 1 && canEdit(view.state) ? main.head : null
}

export function togglePending(view: EditorView, format: Format) {
  const at = caret(view)
  if (at === null || isBlockedContext(view.state, at)) return false
  const { markers } = view.state.field(pending)
  const marker = INLINE_MARKERS[format]
  const matches = (token: string) => token === marker ||
    (format !== 'strike' && token === '_'.repeat(marker.length))
  const closing = closingMarks(view.state, at)
  const index = closing.findIndex(matches)
  if (!markers.length && index >= 0) {
    // Exiting an outer mark also crosses its inner closing delimiters.
    // Resume those styles on the next keystroke, without publishing empty marks.
    view.dispatch({
      selection: { anchor: at + closing.slice(0, index + 1).join('').length },
      effects: setPending.of({ markers: closing.slice(0, index).reverse(), gap: 0 }),
    })
    return true
  }
  // Keep * and ** distinct so each shortcut can be toggled independently.
  const next = markers.some(matches) ? markers.filter(token => !matches(token)) : [...markers, marker]
  view.dispatch({ effects: setPending.of({ markers: next, gap: 0 }) })
  return true
}

export const visualEmphasis = [
  pending,
  Prec.highest(keymap.of([
    { key: 'Enter', run(view) {
      const at = caret(view)
      if (at === null) return false
      const closing = closingMarks(view.state, at).join('')
      // Let the normal Enter command continue lists and preserve line endings.
      if (closing) view.dispatch({ selection: { anchor: at + closing.length } })
      return false
    } },
  ])),
  EditorView.inputHandler.of((view, from, to, text) => {
    if (from !== to || caret(view) !== from || view.composing || /[\r\n]/.test(text)) return false
    const { markers, gap } = view.state.field(pending)
    if (!text.trim()) {
      // Trailing whitespace inside a closing delimiter invalidates Markdown emphasis.
      const closing = markers.length ? [] : closingMarks(view.state, from)
      if (!markers.length && !closing.length) return false
      const at = from + closing.join('').length
      view.dispatch({
        changes: { from: at, insert: text },
        selection: { anchor: at + text.length },
        effects: setPending.of({ markers: closing.length ? closing : markers, gap: closing.length || gap ? gap + text.length : 0 }),
        userEvent: 'input.type',
      })
      return true
    }
    if (!markers.length) return false
    const marker = markers.join('')
    const start = gap ? from - gap - marker.length : from
    const open = gap ? view.state.sliceDoc(from - gap, from) : marker
    const close = gap ? marker : [...marker].reverse().join('')
    // A mobile keyboard can send a whole word and the following space together.
    const word = text.trimEnd()
    const trailing = text.slice(word.length)
    const content = gap ? word : word.trimStart()
    const leading = word.slice(0, word.length - content.length)
    const insert = leading + open + content + close + trailing
    view.dispatch({
      changes: { from: start, to, insert },
      selection: { anchor: start + insert.length - (trailing ? 0 : close.length) },
      effects: trailing ? setPending.of({ markers: gap ? markers : markers.slice().reverse(), gap: trailing.length }) : undefined,
      userEvent: 'input.type',
    })
    return true
  }),
]
