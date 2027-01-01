import { isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { MapMode, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { toast } from 'sonner'
import { Footnote } from '@/components/icons'
import { ySyncAnnotation } from '@/vendor/y-codemirror-next/y-sync'
import { canEdit, isBlockedContext, isEscaped, modulo, visualMode } from './helpers'
import { literalLinks, references } from './references'
import { suggestionMenu } from './suggestion-menu'

type FootnoteChoice = { id: string; marker: string; number: number; text: string }

function footnoteChoices(state: EditorState) {
  const choices: FootnoteChoice[] = []
  for (const [id, note] of references(state).notes) {
    const text = state.sliceDoc(note.body, note.end).replace(/\s+/g, ' ').trim()
    choices[note.number - 1] = { id, marker: note.marker, number: note.number, text }
  }
  return choices
}

function matchingFootnotes(choices: FootnoteChoice[], search: string) {
  const query = search.trim().toLowerCase()
  if (!query) return choices
  const labels: FootnoteChoice[] = []
  const descriptions: FootnoteChoice[] = []
  for (const item of choices) {
    if (item.id === query) labels.unshift(item)
    else if (item.id.includes(query)) labels.push(item)
    else if (item.text.toLowerCase().includes(query)) descriptions.push(item)
  }
  return labels.concat(descriptions)
}

// Reuse the spelling of the definition, even when its display number changes.
function citeFootnote(view: EditorView, id: string, from: number, to: number) {
  const { state } = view
  if (!canEdit(state)) return 'This note is read-only.'
  const source = references(state).notes.get(id)
  if (!source) return 'This footnote is no longer available.'
  const insert = source.marker
  const tr = state.update({
    changes: { from, to, insert }, selection: { anchor: from + insert.length },
    annotations: isolateHistory.of('full'),
    effects: closeMenu.of(null), userEvent: 'input.complete', scrollIntoView: true,
  })
  // A colon, link destination or escaped bracket can change what the parser sees.
  const tree = ensureSyntaxTree(tr.state, tr.newDoc.length, 100)
  if (!tree) return 'Classy is still reading this note. Try again.'
  const result = references(tr.state, tree).notes.get(id)
  if (result?.definition !== tr.changes.mapPos(source.definition, 1) || !result.uses.includes(from))
    return 'Can’t insert this reference here. Choose another location.'
  view.dispatch(tr)
  view.focus()
}

type Menu = { from: number; to: number; choices: FootnoteChoice[]; selected: number }
const { extension, closeMenu, moveSelection } = suggestionMenu<Menu>('footnote')
const blocked = new Set([...literalLinks, 'FootnoteMark', 'HTMLTag', 'LinkLabel'])

// Keep the trigger while a query has no matches, so Backspace can restore the
// list. Escape clears it until the user explicitly types another "[^".
const trigger = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (tr.effects.some(effect => effect.is(closeMenu)) || !canEdit(tr.state)) return null
    if (tr.reconfigured && tr.state.facet(visualMode) !== tr.startState.facet(visualMode)) return null
    if (!tr.docChanged) return tr.selection ? null : value
    const { main, ranges } = tr.newSelection
    if (!main.empty || ranges.length !== 1) return null
    const { head } = main
    const remote = tr.annotation(ySyncAnnotation)
    // A completion must never replace a collaborator's edit inside the query.
    if (remote && value !== null && tr.changes.touchesRange(value, tr.startState.selection.main.head)) return null
    const typing = tr.isUserEvent('input.type')
    let from = value === null ? null : tr.changes.mapPos(value, 1, MapMode.TrackAfter)
    if (typing && head >= 2 && tr.newDoc.sliceString(head - 2, head) === '[^') from = head - 2
    if (from === null || head < from + 2 || head - from > 1000) return null
    if (!typing && !tr.isUserEvent('delete.backward') && !remote) return null
    const before = tr.newDoc.sliceString(from, head)
    if (!/^\[\^[^\[\]\s]*$/.test(before)) return null
    const line = tr.newDoc.lineAt(from)
    const index = from - line.from
    if (isEscaped(line.text, index) || line.text[index - 1] === '[' || isBlockedContext(tr.state, from + 1, blocked)) return null
    const after = line.text.slice(head - line.from)
    if (/^\][:(]|^\(/.test(after) || (after.startsWith(':') && /^ {0,3}$/.test(line.text.slice(0, index)))) return null
    return from
  },
})

const menu = StateField.define<Menu | null>({
  create: () => null,
  update(value, tr) {
    const from = tr.state.field(trigger)
    if (from === null) return null
    if (value && !tr.docChanged && syntaxTree(tr.startState) === syntaxTree(tr.state)) {
      const move = tr.effects.find(effect => effect.is(moveSelection))
      if (!move) return value
      const start = value.selected < 0 && move.value < 0 ? 0 : value.selected
      return { ...value, selected: modulo(start + move.value, value.choices.length) }
    }
    const { head } = tr.newSelection.main
    const choices = matchingFootnotes(footnoteChoices(tr.state), tr.state.sliceDoc(from + 2, head)).slice(0, 8)
    if (!choices.length) return null
    const to = head + Number(tr.state.sliceDoc(head, head + 1) === ']')
    // Keep the same label across reordering. If it disappeared, wait for a new choice.
    const selected = value && (!tr.docChanged || tr.annotation(ySyncAnnotation))
      ? choices.findIndex(choice => choice.id === value.choices[value.selected]?.id) : 0
    return { from, to, choices, selected }
  },
})

const prefix = Decoration.mark({ class: 'tok-meta' })
export const footnoteCompletion = [
  trigger,
  extension({
    field: menu,
    position: menu => menu.from,
    items: (state, menu) => menu.choices.map(({ marker, text, number }) => state.facet(visualMode)
      ? { icon: Footnote, label: number + '. ' + text, description: marker }
      : { icon: Footnote, label: marker, description: text }),
    apply(view, { choices, from, to }, index) {
      if (index < 0) return true
      const error = citeFootnote(view, choices[index].id, from, to)
      if (error) {
        view.dispatch({ effects: closeMenu.of(null) })
        toast.error(error)
      }
      return true
    },
  }),
  EditorView.decorations.from(menu, value => value
    ? Decoration.set([prefix.range(value.from, value.from + 2)]) : Decoration.none),
]
