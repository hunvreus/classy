import { canEdit } from '@/lib/editor/helpers'
import type { EditorView } from '@codemirror/view'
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
export type InlineAction = TargetRange &
  ({ kind: 'language'; label: string; anchor: HTMLElement } | { kind: 'insert'; mode: 'image' | 'all'; upload: (files: File[]) => Promise<boolean> })
export type InlineRequest = InlineAction & { view: EditorView; doc: Text }
export const inlineActions = Facet.define<(request: InlineRequest) => void>()

export function requestInline(view: EditorView, action: InlineAction) {
  const detail: InlineRequest = { ...action, view, doc: view.state.doc }
  for (const open of view.state.facet(inlineActions)) open(detail)
}

export function applyInline(request: TargetRange & { view: EditorView; doc: Text }, insert: string, preserve?: TargetRange) {
  const { view, doc, from, to } = request
  if (!view.dom.isConnected || !canEdit(view.state) || view.state.doc !== doc) {
    toast.error('The note changed. Reopen the editor action and try again.')
    return false
  }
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
