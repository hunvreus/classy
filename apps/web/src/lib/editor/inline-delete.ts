import { canEdit } from '@/lib/editor/helpers'
import { findClusterBreak } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { InlineSpan } from './inline-format'

// A visual selection can touch a marker on either side of the same visible
// boundary. Resolve inner spans first so an empty parent is removed with its child.
function visibleDeletion(from: number, to: number, spans: InlineSpan[]) {
  const edges = spans.filter(s => (from >= s.from && from <= s.to) || (to >= s.from && to <= s.to))
  const keep: { from: number; to: number }[] = []
  for (const span of edges.sort((a, b) => (a.to - a.from) - (b.to - b.from))) {
    if (from >= span.to || to <= span.from || span.start >= span.end) continue
    if (from <= span.start && to >= span.end) {
      from = Math.min(from, span.from)
      to = Math.max(to, span.to)
    } else {
      keep.push({ from: span.from, to: span.start }, { from: span.end, to: span.to })
    }
  }
  const changes = []
  for (const marker of keep.sort((a, b) => a.from - b.from)) {
    if (marker.from >= to) break
    if (from < marker.from) changes.push({ from, to: marker.from })
    from = Math.max(from, marker.to)
  }
  if (from < to) changes.push({ from, to })
  return changes
}

// Deleting only one hidden delimiter would expose the other one, or a link's URL.
export function deleteInline(view: EditorView, spans: InlineSpan[], forward: boolean) {
  const { state } = view
  const { main, ranges } = state.selection
  if (!canEdit(view.state) || ranges.length !== 1) return false
  if (!main.empty) {
    const changes = visibleDeletion(main.from, main.to, spans)
    if (!changes.length) return true
    if (changes.length === 1 && changes[0].from === main.from && changes[0].to === main.to) return false
    view.dispatch({ changes, selection: { anchor: changes[0].from }, userEvent: forward ? 'delete.forward' : 'delete.backward' })
    return true
  }
  // A hidden link destination is content. Delete on the outside of the
  // link, letting cell and block commands handle their usual boundaries.
  const link = spans.find(s => s.kind === 'link' && main.head === (forward ? s.end : s.start))
  const head = link ? (forward ? link.to : link.from) : main.head
  for (const { from, start, end, to } of spans) {
    if (start >= end) continue
    if (head === (forward ? end : start)) {
      view.dispatch({
        changes: [
          { from, to: start },
          { from: end, to },
        ],
        selection: { anchor: forward ? from + end - start : from },
        userEvent: 'delete',
      })
      return true
    }
    if (forward ? head !== from && head !== start : head !== to && head !== end) continue
    // A nested opener or closer can sit immediately inside this marker.
    // Step through it before choosing the grapheme. visibleDeletion removes
    // all enclosing pairs that would be empty after the edit.
    let inner = forward ? start : end
    for (;;) {
      const child = spans.find(s => forward ? s.from === inner : s.to === inner)
      if (!child || child.start >= child.end) break
      const next = forward ? child.start : child.end
      if (next === inner) break
      inner = next
    }
    const text = forward ? state.sliceDoc(inner, end) : state.sliceDoc(start, inner)
    const left = forward ? inner : start + findClusterBreak(text, text.length, false)
    const right = forward ? inner + findClusterBreak(text, 0, true) : inner
    if (left === right || (right - left < end - start && head === inner)) continue
    const changes = visibleDeletion(left, right, spans)
    if (!changes.length) return false
    view.dispatch({
      changes,
      selection: { anchor: changes[0].from },
      userEvent: forward ? 'delete.forward' : 'delete.backward',
    })
    return true
  }
  if (head !== main.head) view.dispatch({ selection: { anchor: head }, userEvent: 'select' })
  return false
}
