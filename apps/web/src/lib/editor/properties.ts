import { focusPendingProperty, focusRow, navigateProperties } from './property-focus'
import { SearchQuery, getSearchQuery, setSearchQuery } from '@codemirror/search'
import { draft, hasDraftInput, propertySession } from './property-session'
import { propertyFiles, previewFilesChanged } from './property-files'
import { EditorSelection, EditorState, Facet, Prec, StateField } from '@codemirror/state'
import { Decoration, EditorView, keymap, runScopeHandlers, WidgetType } from '@codemirror/view'
import { createElement } from 'react'
import { lazyTool } from '@/features/workspace/editor/lazy-tool'
import type { PropertyTableData } from '@/features/workspace/editor/property-table'
import { destroyWidget, renderWidget } from '@/features/workspace/editor/widget-root'
import { canEdit } from './helpers'
import { hasPrimaryModifier } from './modifiers'
import { firstTableCell } from './tables'
import { tablePosition } from './table-selection'

// Reserve the editing controls while a writable note is displaying its initial snapshot.
export const pendingPropertyControls = Facet.define<boolean, boolean>({ combine: values => values.includes(true) })

export const propertyDocument = Facet.define<string, string | undefined>({ combine: keys => keys[0] })

export function finishPropertyEdit(view: EditorView) {
  // Blur commits the current field and can stage a conflict.
  const active = view.dom.ownerDocument.activeElement
  const session = view.state.field(propertySession, false)
  if (session?.edits.size || session?.draft ||
      (active?.closest('.cm-properties') && view.dom.contains(active))) view.focus()
  // An unfinished Add property row stays in the Markdown editor's session.
  // Only unresolved edits to existing properties require a decision here.
  if (!view.state.field(propertySession, false)?.edits.size) return true
  // A conflict can mount after the blur transaction. If a disk operation
  // interrupted the blur, return to the unfinished field itself.
  requestAnimationFrame(() => {
    if (!view.dom.isConnected || !view.hasFocus || !view.state.field(propertySession, false)?.edits.size) return
    focusPendingProperty(view.contentDOM)
  })
  return false
}

export function addProperty(view: EditorView) {
  if (!canEdit(view.state) || !view.state.field(propertySession, false)?.rows) return false
  view.dispatch({ effects: [draft.of(true), EditorView.scrollIntoView(0, { y: 'start' })] })
  return true
}

function enterProperties(view: EditorView, key: 'Tab' | 'Shift-Tab' | 'ArrowUp') {
  const { main, ranges } = view.state.selection
  const block = view.state.field(field).iter()
  if (!block.value || !main.empty || ranges.length > 1) return false
  const first = Math.min(view.state.doc.length, block.to ? block.to + 1 : 0)
  if (view.state.doc.lineAt(main.head).from !== first) return false
  if (key !== 'ArrowUp' && tablePosition(view.state)) return false
  // The first Markdown line may span several visual lines.
  const above = view.moveVertically(main, false).head
  if (above >= first && above < main.head) return false
  const host = view.contentDOM.querySelector('.cm-properties')
  if (!host) return false
  if (key !== 'Tab' && focusRow(host.querySelector('.cm-property-row:last-of-type'))) return true
  host.querySelector<HTMLButtonElement>('.cm-property-title')?.focus()
  return true
}

function focusBody(view: EditorView) {
  view.focus()
  const block = view.state.field(field).iter()
  const start = block.value && block.to ? Math.min(block.to + 1, view.state.doc.length) : 0
  const head = view.state.selection.main.head
  const anchor = head !== start && view.state.doc.lineAt(head).from === start
    ? head : firstTableCell(view.state, view.state.doc.lineAt(start)) ?? start
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
}

const PropertyTable = lazyTool(
  () => import('@/features/workspace/editor/property-table').then(m => m.PropertyTable),
  'Couldn’t load properties. Switch to Markdown to edit them.',
  ({ host, view, data }) => {
    const current = view.state.field(propertySession, false)?.draft
    if (host.isConnected && current && !current.skipFocus && current.request === data.draft?.request) {
      view.dispatch({ effects: draft.of({ skipFocus: true }) })
    }
  },
)

class Properties extends WidgetType {
  constructor(readonly data: PropertyTableData) { super() }
  // Blur and Add can dispatch before the next layout. A one-line estimate
  // would anchor the second scroll snapshot in the body below the table.
  get estimatedHeight() {
    const rows = (this.data.header?.source ?? '').split('\n').length - 1 + Number(!!this.data.draft)
    return 20 + 34 + rows * 37 + (this.data.controls ? 34 : 0)
  }
  eq(other: Properties) {
    const a = this.data, b = other.data
    return a.edits === b.edits && a.rows === b.rows && a.document === b.document && a.header === b.header &&
      a.revision === b.revision && a.files === b.files && a.editable === b.editable && a.controls === b.controls && a.draft === b.draft
  }
  toDOM(view: EditorView) {
    const host = document.createElement('div')
    host.className = 'cm-properties'
    // React mounts asynchronously. Keep the initial measurement anchored to
    // the table instead of the first body line while the host is empty.
    host.style.setProperty('--properties-height', this.estimatedHeight + 'px')
    host.contentEditable = 'false'
    host.onkeydown = event => {
      const destination = navigateProperties(host, event)
      if (destination === 'before') view.focus()
      if (destination === 'body') focusBody(view)
      if (event.isComposing || event.altKey || !hasPrimaryModifier(event) || !/^[zy]$/i.test(event.key)) return
      const input = event.target
      // Preserve native typing history until a field is committed.
      if ((input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) &&
          (input.closest('[data-editing]') || input.value !== input.defaultValue || (input.closest('[data-draft]') && input.value))) return
      if (runScopeHandlers(view, event, 'editor')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    this.updateDOM(host, view)
    return host
  }
  updateDOM(host: HTMLElement, view: EditorView) {
    renderWidget(host, createElement(PropertyTable, { key: this.data.document, host, view, data: this.data }))
    return true
  }
  destroy = destroyWidget
}

const fileRevision = StateField.define({
  create: () => 0,
  update: (version, tr) => version + Number(tr.effects.some(e => e.is(previewFilesChanged))),
})

function header(state: EditorState) {
  const editable = canEdit(state)
  const controls = editable || state.facet(pendingPropertyControls)
  const document = state.facet(propertyDocument)
  const files = state.facet(propertyFiles)
  const revision = state.field(fileRevision)
  const { header: current, rows, edits, draft: request } = state.field(propertySession)
  const draft = controls || hasDraftInput(request) ? request : undefined
  if (!current && !draft && !edits.size) return Decoration.none
  const widget = new Properties({ document, files, rows, edits, revision, header: current, editable, controls, draft })
  if (current) return Decoration.set([Decoration.replace({ widget, block: true, inclusive: true }).range(0, current.end)])
  return Decoration.set([Decoration.widget({ widget, block: true, side: -1 }).range(0)])
}

const field = StateField.define({
  create: header,
  update(old, tr) {
    return tr.reconfigured || tr.effects.some(e => e.is(previewFilesChanged)) ||
      tr.state.field(propertySession) !== tr.startState.field(propertySession) ? header(tr.state) : old
  },
  provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))],
})

// Search the editable body in Visual mode. The same query may remain active
// when switching to Markdown, where the header is ordinary text.
function bodyMatch(_match: string, state: EditorState, from: number) {
  const end = state.field(field, false)?.iter().to
  return !end || from > end
}

export const properties = [
  propertySession, fileRevision, field,
  EditorState.transactionExtender.of(tr => {
    if (!tr.reconfigured && !tr.effects.some(effect => effect.is(setSearchQuery))) return null
    const query = getSearchQuery(tr.state)
    if (!query.search || query.test) return null
    return { effects: setSearchQuery.of(new SearchQuery({ ...query, test: bodyMatch })) }
  }),
  Prec.high(keymap.of([
    { key: 'ArrowUp', run: view => enterProperties(view, 'ArrowUp') },
    { key: 'Tab', run: view => enterProperties(view, 'Tab'), shift: view => enterProperties(view, 'Shift-Tab') },
  ])),
  // The closing fence owns its line break. If the file ends at the fence,
  // materialize the first body line only when the user actually types.
  EditorState.transactionFilter.of(tr => {
    if (!tr.selection && !tr.docChanged && !tr.reconfigured) return tr
    const before = tr.startState.field(field).iter()
    if (before.value && before.to && !tr.isUserEvent('input.format.properties') &&
        (tr.isUserEvent('input') || tr.isUserEvent('delete')) && tr.changes.touchesRange(0, before.to)) {
      const doc = tr.startState.doc
      if (before.to !== doc.length || tr.changes.touchesRange(0, before.to - 1)) return []
      const insert = doc.line(1).text.endsWith('\r') ? '\r\n' : '\n'
      return [tr, { changes: { from: before.to, insert }, sequential: true }]
    }
    const selection = tr.newSelection
    const range = tr.state.field(field, false)?.iter()
    if (!range?.value || !range.to) return tr
    const first = Math.min(range.to + 1, tr.newDoc.length)
    if (selection.ranges.every(r => r.from >= first)) return tr
    const ranges = selection.ranges.map(r => r.from >= first ? r :
      EditorSelection.range(Math.max(first, r.anchor), Math.max(first, r.head)))
    return [tr, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }]
  }),
  EditorView.domEventHandlers({
    mousedown(event, view) {
      // Commit before CodeMirror snapshots the mouse position. Blur can resize the header.
      const active = view.root.activeElement
      if (event.button === 0 && active instanceof HTMLElement && view.contentDOM.contains(active) &&
          active.closest('.cm-properties') && event.target instanceof Element && !event.target.closest('.cm-properties')) active.blur()
      return false
    },
    focus(_, view) {
      const range = view.state.field(field).iter()
      if (range.value && range.to && view.state.selection.main.empty && view.state.selection.main.head <= range.to) {
        view.dispatch({ selection: { anchor: Math.min(range.to + 1, view.state.doc.length) } })
      }
      return false
    },
  }),
]
