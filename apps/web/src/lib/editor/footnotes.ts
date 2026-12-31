import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState, MapMode, Prec, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, keymap, showTooltip, WidgetType } from '@codemirror/view'
import { ySyncAnnotation } from '@/vendor/y-codemirror-next/y-sync'
import { canEdit, isBlockedContext } from './helpers'
import { references } from './references'
import { shortcuts } from './shortcuts'

type Target = { pos: number; id?: string }
type Draft = Target & { original: string; value: string; removed: boolean }
export const openFootnote = StateEffect.define<Target | null>()
const editFootnote = StateEffect.define<string>()

function jump(view: EditorView, anchor: number) {
  view.dispatch({ selection: { anchor }, effects: openFootnote.of(null), scrollIntoView: true, userEvent: 'select' })
  view.focus()
}

function body(state: EditorState, note: { body: number; end: number }) {
  return state.sliceDoc(note.body, note.end).replace(/\r?\n(?: {4}|\t)/g, '\n')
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
      el.title = reference ? this.preview ?? '' : 'Return to reference ' + number
      el.onclick = () => {
        // Text before a marker can change without remounting this button.
        const note = references(view.state).notes.get(id)
        if (!note) return
        if (!reference || !canEdit(view.state)) {
          const target = reference ? note.definition : note.uses[0]
          if (target !== undefined) jump(view, target)
          return
        }
        view.dispatch({ effects: openFootnote.of({ pos: view.posAtDOM(el), id }) })
      }
    }
    return el
  }
}

export function footnoteMarker(state: EditorState, id: string) {
  const note = references(state).notes.get(id)
  return note && new FootnoteMarker(note.number, 'reference', id, body(state, note))
}

function save(view: EditorView, keep = false) {
  const { state } = view
  const draft = state.field(drafts)
  if (!canEdit(state) || !draft?.value.trim() || draft.removed) return
  const { value, pos, id } = draft
  const text = value.trim().replace(/\n/g, '\n    ')
  if (id) {
    const note = references(state).notes.get(id)
    if (!note || (!keep && body(state, note) !== draft.original)) return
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

function editor(view: EditorView) {
  const dom = document.createElement('div')
  dom.className = 'cm-footnote-editor'
  const input = dom.appendChild(document.createElement('textarea'))
  input.setAttribute('aria-label', 'Footnote text')
  input.placeholder = 'Footnote text'
  input.rows = 3
  const message = dom.appendChild(document.createElement('p'))
  message.setAttribute('role', 'status')
  const actions = dom.appendChild(document.createElement('div'))
  function action(label: string, run: () => void) {
    const button = actions.appendChild(document.createElement('button'))
    button.type = 'button'
    button.textContent = label
    button.onclick = run
    return button
  }
  const go = action('Go to footnote', () => {
    const draft = view.state.field(drafts)
    const note = draft?.id && references(view.state).notes.get(draft.id)
    if (note) jump(view, note.definition)
  })
  const cancel = () => {
    view.dispatch({ effects: openFootnote.of(null) })
    view.focus()
  }
  const dismiss = action('Cancel', cancel)
  const submit = action('Save', () => save(view))
  const keep = action('Keep mine', () => save(view, true))
  function update() {
    const { state } = view
    const draft = state.field(drafts)
    if (!draft) return
    if (input.value !== draft.value) input.value = draft.value
    const note = draft.id && references(state).notes.get(draft.id)
    const current = note ? body(state, note) : undefined
    const missing = draft.removed || (!!draft.id && !note)
    const conflict = current !== undefined && current !== draft.original
    input.readOnly = !canEdit(state)
    message.textContent = missing ? 'The footnote or its location was removed. Copy your text before closing.'
      : input.readOnly ? 'This note is read-only. Copy your text before closing.'
      : conflict ? 'This footnote changed. Current text: ' + current : ''
    go.hidden = !note || draft.value !== draft.original || conflict
    dismiss.textContent = conflict && !missing ? 'Use theirs' : 'Cancel'
    submit.textContent = draft.id ? 'Save' : 'Insert'
    submit.hidden = conflict
    keep.hidden = !conflict
    submit.disabled = keep.disabled = missing || input.readOnly || !draft.value.trim()
  }
  update()
  input.oninput = () => view.dispatch({ effects: editFootnote.of(input.value) })
  dom.onkeydown = event => {
    event.stopPropagation()
    if (event.key === 'Escape') cancel()
    else if (event.target === input && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      if (!submit.hidden) submit.click()
    }
  }
  const outside = (event: Event) => {
    const draft = view.state.field(drafts)
    if (draft && draft.value === draft.original && !dom.contains(event.target as Node))
      view.dispatch({ effects: openFootnote.of(null) })
  }
  return {
    dom, update,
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
    for (const effect of tr.effects) {
      if (effect.is(openFootnote)) {
        if (!effect.value) return null
        if (value && value.original !== value.value) return value
        const { id } = effect.value
        const note = id && references(tr.state).notes.get(id)
        const original = note ? body(tr.state, note) : ''
        return { ...effect.value, original, value: original, removed: false }
      }
      if (value && effect.is(editFootnote)) return { ...value, value: effect.value }
    }
    if (!value) return null
    if (tr.selection && value.original === value.value && !tr.annotation(ySyncAnnotation)) return null
    if (!tr.docChanged) return value
    const pos = tr.changes.mapPos(value.pos, 1, MapMode.TrackDel)
    return { ...value, pos: pos ?? tr.changes.mapPos(value.pos), removed: value.removed || pos === null }
  },
  provide: field => [
    // Stable factory identity keeps the textarea and its native selection alive.
    showTooltip.from(field, draft => draft && { pos: draft.pos, create: editor }),
    EditorView.decorations.compute([field], state => {
      const draft = state.field(field)
      if (!draft || draft.id) return Decoration.none
      const before = [...references(state).notes.values()].filter(note => note.uses[0] < draft.pos)
      const widget = new FootnoteMarker(before.length + 1, 'reference')
      return Decoration.set([Decoration.widget({ widget, side: 1 }).range(draft.pos)])
    }),
  ],
})

// Only a complete, local deletion of every marker can remove its definition.
export const cleanFootnotes = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !tr.isUserEvent('delete') || tr.isUserEvent('delete.cut') || tr.annotation(ySyncAnnotation)) return tr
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
