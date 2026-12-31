import type { StateEffect } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { canEdit } from './helpers'
import { matchesHeader, propertyEdits, type PropertyHeader, type PropertyPatch } from './property-edits'
import { draft, editProperty, propertySession, sameProperty, type NewProperty, type PropertyAction, type PropertyChange, type PropertyRow } from './property-session'
import type { PropertyValue } from './property-values'

type PropertyCommand =
  | { kind: 'create'; request: number; name: string; value: PropertyValue }
  | { kind: 'move'; row: PropertyRow; target: PropertyRow }
  | { kind: 'remove'; row: PropertyRow }
  | { kind: 'save'; row: PropertyRow; change: PropertyChange; resolve?: 'keep' | 'restore' }

const emptyHeader: PropertyHeader = { start: 0, source: '', offset: 0, length: 0 }

export function propertyActions(view: EditorView, host: HTMLElement, snapshot = emptyHeader, request?: number) {
  const currentDraft = () => host.isConnected && request !== undefined && request === view.state.field(propertySession).draft?.request
  return {
    measure: () => view.requestMeasure(),
    add() {
      if (host.isConnected && canEdit(view.state)) view.dispatch({ effects: [draft.of(true), view.scrollSnapshot()] })
    },
    cancel() {
      if (!currentDraft()) return
      view.dispatch({ effects: [draft.of(false), view.scrollSnapshot()] })
      view.focus()
    },
    edit(action: PropertyAction) {
      if (host.isConnected) view.dispatch({ effects: editProperty.of(action) })
    },
    updateDraft(value: Partial<Omit<NewProperty, 'request'>>) {
      if (currentDraft()) view.dispatch({ effects: draft.of(value) })
    },
    write: (command: PropertyCommand) => host.isConnected && writeProperty(view, snapshot, command),
  }
}

// React can be one or more transactions behind. Resolve identity, permissions,
// conflicts and source spans together at the point of dispatch.
function writeProperty(view: EditorView, snapshot: PropertyHeader, command: PropertyCommand) {
  if (!canEdit(view.state)) return false
  const { rows, header, edits, draft: current } = view.state.field(propertySession)
  const plan = propertyEdits(header ?? { ...emptyHeader, offset: Number(view.state.sliceDoc(0, 1) === '\uFEFF') })
  const effects: StateEffect<unknown>[] = []
  let changes: PropertyPatch | undefined
  if (command.kind === 'create') {
    if (!rows || command.request !== current?.request || rows.some(row => row.property.name === command.name)) return false
    changes = plan.create(command.name, command.value)
    effects.push(draft.of(false))
  } else if (command.kind === 'save') {
    const { row: { id, property: rendered }, change, resolve } = command
    const edit = edits.get(id)
    const base = edit?.base ?? rendered
    if (base.type === 'yaml') return false
    const live = rows?.find(row => row.id === id)?.property
    const matches = sameProperty(rendered, live)
    const name = 'name' in change ? change.name : base.name
    const taken = ('name' in change || !live) && rows?.some(row => row.id !== id && row.property.name === name)
    if (!resolve && (edit?.conflict || !matches || taken)) {
      view.dispatch({ effects: editProperty.of({ kind: 'stage', id, base, pending: change }) })
      return false
    }
    if (!rows || taken || (resolve && (!edit?.conflict || edit.pending !== change))) return false
    if (resolve === 'restore') {
      if (live) return false
      changes = 'name' in change ? plan.restore(name, base) : plan.create(name, change.value)
    } else {
      if (!live || !matches || live.type === 'yaml') return false
      changes = 'name' in change ? plan.rename(live, name) : plan.update(live, change.value)
    }
    effects.push(editProperty.of({ kind: 'release', id }))
  } else {
    // A drag or a destructive menu action only applies to the snapshot it showed.
    if (!rows || !matchesHeader(snapshot, header)) return false
    const { property, id } = command.row
    if (command.kind === 'move') changes = plan.move(property, command.target.property)
    else {
      if (edits.has(id) || property.type === 'yaml') return false
      changes = plan.remove(property)
    }
  }
  if (!changes) {
    view.dispatch({ effects })
    return true
  }
  view.dispatch({ changes, effects: [...effects, view.scrollSnapshot()], userEvent: 'input.format.properties' })
  // A committed input or deleted menu trigger can disappear during render.
  requestAnimationFrame(() => {
    if (view.dom.isConnected && document.activeElement === document.body) view.focus()
  })
  return true
}
