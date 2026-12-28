import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, Prec, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, keymap, showTooltip, WidgetType } from '@codemirror/view'
import { ySyncAnnotation } from '@/vendor/y-codemirror-next/y-sync'
import { canEdit, isBlockedContext } from './helpers'
import { references } from './references'
import { shortcuts } from './shortcuts'

type Draft = { pos: number; id?: string }
export const openFootnote = StateEffect.define<Draft | null>()

function jump(view: EditorView, anchor: number) {
  view.dispatch({ selection: { anchor }, effects: openFootnote.of(null), scrollIntoView: true, userEvent: 'select' })
  view.focus()
}

function body(state: EditorState, note: { body: number; end: number }) {
  return state.sliceDoc(note.body, note.end).replace(/\r?\n(?: {4}|\t)/g, '\n')
}

export class FootnoteMarker extends WidgetType {
  constructor(readonly number: number, readonly id?: string, readonly target?: number, readonly preview?: string, readonly back = false) { super() }
  eq(other: FootnoteMarker) {
    return this.number === other.number && this.id === other.id && this.target === other.target && this.preview === other.preview && this.back === other.back
  }
  toDOM(view: EditorView) {
    const { number, id, target } = this
    const label = String(number)
    const el = document.createElement(target == null ? 'span' : 'button')
    el.className = id ? 'cm-footnote' : this.back ? 'cm-footnote-return' : 'cm-footnote-number'
    el.textContent = el.className === 'cm-footnote-return' ? '↩\uFE0E' : label
    if (target != null) {
      el.setAttribute('type', 'button')
      el.setAttribute('aria-label', (id ? 'Footnote ' : 'Return to reference ') + label)
      el.title = id ? this.preview ?? '' : 'Return to reference ' + label
      el.onclick = () => {
        if (!id || !canEdit(view.state)) return jump(view, target)
        view.dispatch({ effects: openFootnote.of({ pos: view.posAtDOM(el), id }) })
      }
    }
    return el
  }
}

export function footnoteMarker(state: EditorState, id: string) {
  const note = references(state).notes.get(id)
  return note && new FootnoteMarker(note.number, id, note.definition, body(state, note))
}

function save(view: EditorView, draft: Draft, value: string) {
  const { state } = view
  if (!canEdit(state) || !value.trim() || state.field(drafts) !== draft) return
  const text = value.trim().replace(/\n/g, '\n    ')
  const { pos, id } = draft
  if (id) {
    const note = references(state).notes.get(id)
    if (!note) return
    const from = note.body
    const insert = (state.sliceDoc(from - 1, from) === ':' ? ' ' : '') + text
    view.dispatch({ changes: { from, to: note.end, insert }, effects: openFootnote.of(null), userEvent: 'input.format.footnote' })
  } else {
    const doc = state.doc.toString()
    const used = new Set(Array.from(doc.matchAll(/\[\^(\d+)\]/g), match => match[1]))
    let next = 1
    while (used.has(String(next))) next++
    const marker = '[^' + next + ']'
    const gap = pos < doc.length && doc.endsWith('\n\n') ? '' : pos < doc.length && doc.endsWith('\n') ? '\n' : '\n\n'
    view.dispatch({
      changes: [{ from: pos, insert: marker }, { from: doc.length, insert: gap + marker + ': ' + text }],
      selection: { anchor: pos + marker.length }, effects: openFootnote.of(null), userEvent: 'input.format.footnote',
    })
  }
  view.focus()
}

function editor(view: EditorView, draft: Draft) {
  const dom = document.createElement('div')
  dom.className = 'cm-footnote-editor'
  const input = dom.appendChild(document.createElement('textarea'))
  input.setAttribute('aria-label', 'Footnote text')
  input.placeholder = 'Footnote text'
  input.rows = 3
  const actions = dom.appendChild(document.createElement('div'))
  function action(label: string, run: () => void) {
    const button = actions.appendChild(document.createElement('button'))
    button.type = 'button'
    button.textContent = label
    button.onclick = run
    return button
  }
  const note = draft.id && references(view.state).notes.get(draft.id)
  if (note) {
    input.value = body(view.state, note)
    action('Go to footnote', () => jump(view, note.definition))
  }
  const cancel = () => {
    view.dispatch({ effects: openFootnote.of(null) })
    view.focus()
  }
  action('Cancel', cancel)
  const submit = action(draft.id ? 'Save' : 'Insert', () => save(view, draft, input.value))
  submit.disabled = !input.value.trim()
  input.oninput = () => { submit.disabled = !input.value.trim() }
  dom.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape') cancel()
    else if (event.target === input && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      submit.click()
    }
  }
  const outside = (event: Event) => {
    if (!dom.contains(event.target as Node)) view.dispatch({ effects: openFootnote.of(null) })
  }
  return {
    dom,
    mount() {
      document.addEventListener('pointerdown', outside, true)
      queueMicrotask(() => { if (dom.isConnected) input.focus({ preventScroll: true }) })
    },
    destroy() { document.removeEventListener('pointerdown', outside, true) },
  }
}

const drafts = StateField.define<Draft | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(openFootnote)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
  provide: field => [
    showTooltip.from(field, draft => draft && { pos: draft.pos, create: view => editor(view, draft) }),
    EditorView.decorations.compute([field], state => {
      const draft = state.field(field)
      if (!draft || draft.id) return Decoration.none
      const before = [...references(state).notes.values()].filter(note => note.uses[0] < draft.pos)
      const widget = new FootnoteMarker(before.length + 1, 'draft')
      return Decoration.set([Decoration.widget({ widget, side: 1 }).range(draft.pos)])
    }),
  ],
})

// Only a complete, local deletion of every marker can remove its definition.
export const cleanFootnotes = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !tr.isUserEvent('delete') || tr.annotation(ySyncAnnotation)) return tr
  const removed: { from: number; to: number }[] = []
  tr.changes.iterChanges((from, to) => {
    if (tr.startState.sliceDoc(from, to).includes('[^')) removed.push({ from, to })
  })
  if (!removed.length) return tr
  const { doc } = tr.startState
  // A marker outside the viewport can still reference a visible definition.
  const tree = ensureSyntaxTree(tr.startState, doc.length, 20)
  if (!tree) return tr
  const blocks: { from: number; to: number }[] = []
  for (const [id, note] of references(tr.startState, tree).notes) {
    if (!note.uses.length || tr.changes.touchesRange(note.definition, note.end)) continue
    if (!note.uses.every(pos => removed.some(r => r.from <= pos && r.to >= pos + id.length + 3))) continue
    // The reference index yields definitions in document order. Remove a
    // run together so the separator before the final run is consumed once.
    const from = doc.lineAt(note.definition).from
    const last = blocks.at(-1)
    if (last && /^\r?\n(?:[ \t]*\r?\n)?$/.test(doc.sliceString(last.to, from))) last.to = note.end
    else blocks.push({ from, to: note.end })
  }
  if (!blocks.length) return tr
  const changes = blocks.map(({ from, to }) => {
    const first = doc.lineAt(from)
    if (to < doc.length) to = doc.lineAt(to).to + 1
    else if (first.number > 1) {
      const previous = doc.line(first.number - 1)
      from = previous.text.trim() ? previous.to : previous.from - 1
      if (from > 0 && doc.sliceString(from - 1, from) === '\r') from--
    }
    return { from: tr.changes.mapPos(Math.max(from, 0)), to: tr.changes.mapPos(to) }
  })
  return [tr, { changes, sequential: true }]
})

export const footnotes = [
  drafts,
  Prec.highest(keymap.of([{ key: shortcuts.footnote.key, run(view) {
    const pos = view.state.selection.main.to
    if (!canEdit(view.state) || isBlockedContext(view.state, pos)) return false
    view.dispatch({ effects: openFootnote.of({ pos }) })
    return true
  } }])),
]
