import { isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { MapMode, Prec, StateEffect, StateField, type EditorState } from '@codemirror/state'
import { EditorView, keymap, WidgetType } from '@codemirror/view'
import { toast } from 'sonner'
import { sharedAppend } from '@/vendor/y-codemirror-next/y-append'
import { ySyncFacet } from '@/vendor/y-codemirror-next/y-sync'
import { footnoteCompletion } from './footnote-completion'
import { canEdit, isBlockedContext, visualMode } from './helpers'
import { lineBreakAt } from './line-endings'
import { footnoteDefinition, references } from './references'
import { shortcuts } from './shortcuts'

type Citation = { pos: number; id: string }
const followFootnote = StateEffect.define<Citation>()

// Remember the actual marker, not its ordinal. A peer can insert another use before it.
const origins = StateField.define<ReadonlyMap<string, number>>({
  create: () => new Map(),
  update(value, tr) {
    const followed = tr.effects.find(effect => effect.is(followFootnote))
    if (!followed && (!tr.docChanged || !value.size)) return value
    const next = new Map<string, number>()
    for (const [id, pos] of value) {
      const mapped = tr.changes.mapPos(pos, 1, MapMode.TrackAfter)
      if (mapped !== null) next.set(id, mapped)
    }
    if (followed) next.set(followed.value.id, followed.value.pos)
    return next
  },
})

function jump(view: EditorView, anchor: number, origin?: Citation) {
  view.dispatch({
    selection: { anchor }, effects: origin && followFootnote.of(origin),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true, userEvent: 'select.footnote',
  })
  view.focus()
}

export class FootnoteMarker extends WidgetType {
  constructor(readonly number: number, readonly kind: 'reference' | 'definition' | 'return',
    readonly id?: string, readonly preview?: string) { super() }
  eq(other: FootnoteMarker) {
    return this.number === other.number && this.kind === other.kind && this.id === other.id && this.preview === other.preview
  }
  toDOM(view: EditorView) {
    const { number, kind, id } = this
    const reference = kind === 'reference'
    const el = document.createElement(id ? 'button' : 'span')
    el.className = reference ? 'cm-footnote' : kind === 'return' ? 'cm-footnote-return' : 'cm-footnote-number'
    el.textContent = kind === 'return' ? '↩\uFE0E' : String(number)
    if (id) {
      el.setAttribute('type', 'button')
      el.setAttribute('aria-label', (reference ? 'Footnote ' : 'Return to reference ') + number)
      el.title = reference ? this.preview ?? '' : 'Return to reference'
      el.onclick = () => {
        // Text before a marker can change without remounting this button.
        const note = references(view.state).notes.get(id)
        if (!note) return
        if (!reference) {
          const origin = view.state.field(origins).get(id)
          const target = origin !== undefined && note.uses.includes(origin) ? origin : note.uses[0]
          if (target !== undefined) jump(view, target)
          return
        }
        jump(view, note.body, { pos: view.posAtDOM(el), id })
      }
    }
    return el
  }
}

export function footnoteMarker(state: EditorState, id: string) {
  const note = references(state).notes.get(id)
  if (!note) return
  const preview = state.sliceDoc(note.body, note.end).replace(/\r?\n(?: {4}|\t)/g, '\n')
  return new FootnoteMarker(note.number, 'reference', id, preview)
}

// Replace the slash query or insert after the selection. The marker and
// definition are one undoable edit. Typing afterwards is ordinary document text.
export function insertFootnote(view: EditorView, from = view.state.selection.main.to, to = from) {
  const { state } = view
  // At a closing backtick the insertion point is outside the code span.
  if (!canEdit(state) || isBlockedContext(state, from, undefined, 0)) return false

  const { doc } = state
  const before = ensureSyntaxTree(state, doc.length, 100)
  if (!before) return parsing()
  const { labels } = references(state, before)
  let next = 1
  while (labels.has(String(next))) next++
  const id = String(next)
  const marker = '[^' + id + ']'
  const eol = lineBreakAt(doc, doc.lines)
  // A peer may already be filling the last blank line. A shared definition
  // needs at least one line break of its own, even after an empty line.
  const trailing = doc.lines > 1 && doc.line(doc.lines).length === 0
  let gap = eol + eol
  if (trailing && to < doc.length) {
    const previous = doc.line(doc.lines - 1)
    gap = to >= previous.from || previous.text.trim() || state.facet(ySyncFacet) ? eol : ''
  }
  const prefix = marker + ': '
  const append = doc.length - (to - from) + marker.length
  const definition = append + gap.length
  const suffix = gap + prefix + (trailing ? eol : '')
  const tr = state.update({
    changes: [
      { from, to, insert: marker },
      { from: doc.length, insert: suffix },
    ],
    selection: { anchor: definition + prefix.length }, effects: followFootnote.of({ id, pos: from }),
    annotations: [isolateHistory.of('full'), sharedAppend.of({
      from: append,
      keep(state, at, owns) {
        const note = references(state).notes.get(id)
        return !note || note.definition !== at + gap.length || note.end !== note.body ||
          state.sliceDoc(at, at + suffix.length) !== suffix || note.uses.some(pos => !owns(pos))
      },
    })],
    scrollIntoView: true, userEvent: 'input.format.footnote',
  })
  // Reject both changes if a link, unfinished fence or other syntax absorbs either half.
  const tree = ensureSyntaxTree(tr.state, tr.newDoc.length, 100)
  if (!tree) return parsing()
  const note = references(tr.state, tree).notes.get(id)
  if (note?.definition !== definition || !note.uses.includes(from)) {
    toast.error('Can’t insert the footnote here. Check for an unclosed block or choose another location.')
    return true
  }
  view.dispatch(tr)
  view.focus()
  return true
}

function parsing() {
  toast.error('Classy is still reading this note. Try again.')
  return true
}

function footnoteBreak(view: EditorView, continuation: boolean) {
  const { state } = view
  if (!continuation && !state.facet(visualMode)) return false
  const { main, ranges } = state.selection
  if (!canEdit(state) || ranges.length !== 1 || !main.empty) return false
  let node = syntaxTree(state).resolve(main.head, -1)
  while (node.parent && node.name !== 'FootnoteDefinition') node = node.parent
  if (node.name !== 'FootnoteDefinition') return false
  const mark = node.getChild('FootnoteMark')!
  if (main.head < mark.to || (!continuation && !footnoteDefinition(state, mark.from, mark.to))) return false
  // An unindented line alone can still be a lazy continuation in other readers.
  const eol = lineBreakAt(state.doc, state.doc.lineAt(main.head).number)
  const insert = eol + (continuation ? '    ' : eol)
  view.dispatch(state.replaceSelection(insert), { scrollIntoView: true, userEvent: 'input.type' })
  return true
}

export const footnotes = [
  footnoteCompletion,
  origins,
  Prec.highest(keymap.of([
    { key: shortcuts.footnote.key, run: insertFootnote },
    { key: 'Shift-Enter', run: view => footnoteBreak(view, true) },
  ])),
  // Give suggestion menus first refusal on Enter.
  Prec.high(keymap.of([{ key: 'Enter', run: view => footnoteBreak(view, false) }])),
]
