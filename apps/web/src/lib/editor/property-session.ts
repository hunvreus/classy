import { syntaxTree } from '@codemirror/language'
import { frontmatterNode } from './helpers'
import { MapMode, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state'
import { readProperties, type EditableProperty, type Property, type PropertyType, type PropertyValue } from './property-values'

type PendingValue = { value: PropertyValue; hint?: PropertyType }
export type PropertyChange = PendingValue | { name: string }
export type NewProperty = { request: number; name: string; type?: PropertyType; input?: string; skipFocus?: boolean }
type PropertyInput = { type: PropertyType | 'name'; input: string }
export type PropertyEdit = PropertyInput & {
  base: EditableProperty
  conflict: boolean
  pending?: PropertyChange
}
export type PropertyRow = { id: number; version: number; property: Property }

export function sameProperty(a: Property, b?: Property) {
  return a.name === b?.name && a.type === b.type && a.raw === b.raw
}

function frontmatter(state: EditorState) {
  const node = frontmatterNode(syntaxTree(state))
  if (!node) return
  const marks = node.getChildren('DashLine')
  if (marks.length !== 2) return
  const offset = state.doc.line(2).from
  const last = state.doc.lineAt(marks[1].from)
  return { start: node.from, offset, source: state.sliceDoc(offset, last.from), length: Math.min(state.doc.length, last.to + 1), end: last.to }
}

export type PropertySession = {
  header: ReturnType<typeof frontmatter>
  rows: PropertyRow[] | null
  edits: ReadonlyMap<number, PropertyEdit>
  nextId: number
  draft?: NewProperty
}

export const draft = StateEffect.define<boolean | Partial<Omit<NewProperty, 'request'>>>()
export type PropertyAction =
  | { kind: 'input'; id: number; base: EditableProperty; value: PropertyInput }
  | { kind: 'stage'; id: number; base: EditableProperty; pending: PropertyChange }
  | { kind: 'release'; id: number }

export const editProperty = StateEffect.define<PropertyAction>()

function sameChange(a: PropertyChange, b: PropertyChange) {
  if ('name' in a || 'name' in b) return 'name' in a && 'name' in b && a.name === b.name
  if (a.hint !== b.hint || a.value.type !== b.value.type) return false
  const left = a.value.value, right = b.value.value
  return left === right || (Array.isArray(left) && Array.isArray(right) &&
    left.length === right.length && left.every((value, i) => value === right[i]))
}

function applyEdit(session: PropertySession, action: PropertyAction): PropertySession {
  const { id } = action
  const edits = new Map(session.edits)
  const old = edits.get(id)
  const row = session.rows?.find(row => row.id === id)
  if (action.kind === 'release') {
    if (!edits.delete(id)) return session
    // Reset uncontrolled inputs on resolution, even when a peer undid the change.
    const rows = old?.conflict && row && session.rows
      ? session.rows.map(item => item === row ? { ...row, version: row.version + 1 } : item)
      : session.rows
    return { ...session, rows, edits }
  }
  const base = old?.base ?? action.base
  if (action.kind === 'input') {
    edits.set(id, { base, ...action.value, conflict: old?.conflict || !sameProperty(base, row?.property) })
  } else {
    const { pending } = action
    // Clicking a resolution button can re-submit the same input on blur.
    if (old?.pending && sameChange(old.pending, pending)) return session
    const value: PropertyInput = 'name' in pending ? { type: 'name', input: pending.name } :
      { type: pending.value.type, input: Array.isArray(pending.value.value) ? old?.input ?? '' : pending.value.value }
    edits.set(id, { ...value, base, pending, conflict: true })
  }
  return { ...session, edits }
}

function reconcile(state: EditorState, previous: PropertySession, tr?: Transaction): PropertySession {
  const header = frontmatter(state)
  if (header?.start === previous.header?.start && header?.source === previous.header?.source && header?.length === previous.header?.length &&
      header?.offset === previous.header?.offset && header?.end === previous.header?.end) return previous

  const parsed = header ? readProperties(header.source) : []
  let nextId = previous.nextId
  const byName = new Map<string, PropertyRow>()
  const byPosition = new Map<number, PropertyRow>()
  // A temporarily invalid mapping or a removed key must not destroy local input.
  for (const [id, edit] of previous.edits) {
    byName.set(edit.base.name, { id, version: 0, property: edit.base })
  }
  if (previous.header && tr && header) {
    for (const row of previous.rows ?? []) {
      byName.set(row.property.name, row)
      // The separator survives a rename. Reorders replace the entire span.
      const position = tr.changes.mapPos(previous.header.offset + row.property.keyEnd, 1, MapMode.TrackAfter)
      if (position !== null) byPosition.set(position - header.offset, row)
    }
  }
  const assigned = new Set<number>()
  for (const property of parsed ?? []) {
    const mapped = byPosition.get(property.keyEnd)
    if (mapped) assigned.add(mapped.id)
  }
  const rows = parsed?.map(property => {
    const named = byName.get(property.name)
    const old = byPosition.get(property.keyEnd) ?? (named && !assigned.has(named.id) ? named : undefined)
    if (old) assigned.add(old.id)
    return { id: old?.id ?? nextId++, version: old?.version ?? 0, property }
  }) ?? null
  const edits = new Map(previous.edits)
  for (const [id, edit] of edits) {
    // A peer can temporarily invalidate the YAML while typing. Only an
    // explicit pending decision survives a return to the original value.
    const conflict = !!edit.pending || !sameProperty(edit.base, rows?.find(row => row.id === id)?.property)
    if (conflict !== edit.conflict) edits.set(id, { ...edit, conflict })
  }
  return { ...previous, header, rows, nextId, edits }
}

// These effects never enter Markdown, Y.Text or undo history. Only explicit
// cancellation or the transaction committing a change releases its input.
export const propertySession = StateField.define<PropertySession>({
  create: state => reconcile(state, { header: undefined, rows: [], edits: new Map(), nextId: 1 }),
  update(previous, tr) {
    let session = previous
    for (const effect of tr.effects) {
      if (effect.is(editProperty)) session = applyEdit(session, effect.value)
      if (effect.is(draft)) {
        const { nextId, draft: current } = session
        if (effect.value === true) {
          session = { ...session, nextId: nextId + 1, draft: { name: '', ...current, request: nextId, skipFocus: false } }
        } else if (current) {
          session = { ...session, draft: effect.value ? { ...current, ...effect.value } : undefined }
        }
      }
    }
    return tr.docChanged || tr.reconfigured || syntaxTree(tr.state) !== syntaxTree(tr.startState)
      ? reconcile(tr.state, session, tr) : session
  },
})

// Only typed input is unsaved work. An empty Add property row is disposable.
export function hasDraftInput(draft?: NewProperty) {
  return !!(draft?.name.trim() || draft?.input)
}

export function hasPropertyInput(state: EditorState) {
  const session = state.field(propertySession, false)
  return !!session?.edits.size || hasDraftInput(session?.draft)
}

// A reconnect replaces the Yjs binding and editor state. Reconcile only
// against the confirmed document, whether writable or locked.
export function resumeProperties(previous: PropertySession) {
  return propertySession.init(state => reconcile(state, previous))
}
