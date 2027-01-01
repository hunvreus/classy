import type { EditorView } from '@codemirror/view'
import type { TargetRange } from './inline-actions'

// A caret outside a standalone block belongs on its own text line.
export function blockCaretRect(block: HTMLElement, before: boolean) {
  const rect = block.getBoundingClientRect()
  const height = parseFloat(getComputedStyle(block).lineHeight)
  if (!Number.isFinite(height)) return null
  const top = before ? rect.top - height : rect.bottom
  return { left: rect.left, right: rect.left, top, bottom: top + height }
}

// Measure the rendered range, including replacement widgets such as images.
function editorRangeRect(view: EditorView, { from, to }: TargetRange) {
  if (from < 0 || to > view.state.doc.length || from < view.viewport.from || to > view.viewport.to) return null
  if (from !== to) {
    const a = view.domAtPos(from)
    const b = view.domAtPos(to)
    const range = view.dom.ownerDocument.createRange()
    range.setStart(a.node, a.offset)
    range.setEnd(b.node, b.offset)
    const rect = range.getBoundingClientRect()
    if (rect.width || rect.height) return rect
  }
  const start = view.coordsAtPos(from)
  if (!start) return null
  const end = from === to ? start : view.coordsAtPos(to) ?? start
  const x = Math.min(start.left, end.left)
  const y = Math.min(start.top, end.top)
  return new DOMRect(x, y, Math.max(start.right, end.right) - x, Math.max(start.bottom, end.bottom) - y)
}

export function centeredRange(view: EditorView, range: TargetRange, dom: HTMLElement) {
  // A selection can extend far beyond the rendered lines. Measure only the
  // rendered portion, and anchor tall selections inside the visible scroller.
  const from = Math.max(range.from, view.viewport.from)
  const to = Math.min(range.to, view.viewport.to)
  const rect = from <= to ? editorRangeRect(view, { from, to }) : null
  const center = rect ? (rect.left + rect.right) / 2 : -1
  let top = rect?.top ?? -1
  let bottom = rect?.bottom ?? -1
  const menu = dom.getBoundingClientRect()
  const viewport = view.scrollDOM.getBoundingClientRect()
  if (bottom > viewport.top && top < viewport.bottom && bottom - top > viewport.height / 2) {
    top = bottom = (Math.max(top, viewport.top) + Math.min(bottom, viewport.bottom)) / 2
  }
  return {
    offset: { x: -menu.width / 2, y: 8 },
    coords: { top, bottom, left: center, right: center },
  }
}

export function editorRangeAnchor(view: EditorView, range: TargetRange) {
  return {
    current: {
      // Floating UI discovers scroll ancestors from the content inside .cm-scroller.
      contextElement: view.contentDOM,
      getBoundingClientRect() {
        if (view.dom.isConnected) {
          const rect = editorRangeRect(view, range)
          if (rect) return rect
        }
        // A virtualized line has no anchor until it comes back into view.
        return new DOMRect(-1, -1, 0, 0)
      },
    },
  }
}
