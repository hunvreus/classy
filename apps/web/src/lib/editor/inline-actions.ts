import { canEdit } from '@/lib/editor/helpers'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { Facet, StateEffect, type Text } from '@codemirror/state'
import { toast } from 'sonner'

export type FileSelectMode = 'all' | 'image'

export const openFileSelect = StateEffect.define<{ mode: FileSelectMode; position: number }>({
  map(value, mapping) {
    return {
      ...value,
      position: mapping.mapPos(value.position),
    }
  },
})

export const filePicker = Facet.define<boolean, boolean>({ combine: values => values.some(Boolean) })
export const notePath = Facet.define<() => string | undefined>()

export type TargetRange = { from: number; to: number }
type Picker =
  | { kind: 'language'; label: string; anchor: HTMLElement }
  | { kind: 'insert'; mode: FileSelectMode; upload: (files: File[], position: number) => Promise<boolean> }
type InlineTarget = TargetRange & { view: EditorView; doc: Text | null; anchor?: HTMLElement }
export type InlineRequest = Picker & { target: InlineTarget }

// Keep one live target per editor. An overlapping change or a lock invalidates
// it permanently, even if a later undo restores the same text.
const picker = ViewPlugin.fromClass(class {
  active: InlineTarget | null = null
  update({ changes, state, startState, docChanged }: ViewUpdate) {
    const target = this.active
    if (!target) return
    if (!canEdit(state) || target.doc !== startState.doc || changes.touchesRange(target.from, target.to)) {
      this.clear()
    } else if (docChanged) {
      target.from = changes.mapPos(target.from)
      target.to = changes.mapPos(target.to)
      target.doc = state.doc
    }
  }
  destroy() { this.clear() }
  clear() {
    if (this.active) this.active.doc = null
    this.active = null
  }
})

export const inlineActions = Facet.define<(request: InlineRequest) => void>({ enables: picker })

export function requestInline(view: EditorView, { from, to, ...action }: Picker & TargetRange) {
  const session = view.plugin(picker)
  if (!session || !canEdit(view.state)) return
  session.clear()
  const anchor = action.kind === 'language' ? action.anchor : undefined
  const target = { from, to, view, doc: view.state.doc, anchor }
  session.active = target
  for (const open of view.state.facet(inlineActions)) open({ ...action, target })
}

export function closeInline({ target }: InlineRequest) {
  const session = target.view.plugin(picker)
  if (session?.active === target) session.clear()
}

export function validTarget({ doc, view, anchor }: InlineTarget) {
  // A removed fence can leave the language token itself untouched.
  if (view.dom.isConnected && canEdit(view.state) && view.state.doc === doc &&
      (!anchor || view.contentDOM.contains(anchor))) return true
  toast.error('The note changed. Reopen the editor action and try again.')
  return false
}

export function applyInline(target: InlineTarget, insert: string, preserve?: TargetRange) {
  if (!validTarget(target)) return false
  const { view, from, to } = target
  view.dispatch({
    changes: { from, to, insert },
    selection: preserve
      ? { anchor: preserve.from, head: preserve.to + insert.length - (to - from) }
      : { anchor: from + insert.length },
    effects: preserve ? view.scrollSnapshot() : undefined,
    userEvent: 'input.format',
    scrollIntoView: !preserve,
  })
  return true
}
