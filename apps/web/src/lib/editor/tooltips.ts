import { closeHoverTooltips, EditorView, hasHoverTooltips, tooltips, ViewPlugin } from '@codemirror/view'

// A hover timer may still be pending when scrolling starts.
const scrolled = new WeakSet<EditorView>()
export function hoverAfterScroll(view: EditorView) {
  return scrolled.has(view)
}

// Let the browser scroll the overlays with the text. CodeMirror still owns
// placement, clipping and flipping when the anchor approaches a viewport edge.
export function editorTooltips() {
  const parent = document.createElement('div')
  parent.className = 'cm-editor-tooltips'
  return [
    ViewPlugin.define(view => {
      view.scrollDOM.append(parent)
      return { destroy: () => parent.remove() }
    }),
    EditorView.domEventHandlers({
      mousemove(_, view) {
        scrolled.delete(view)
      },
      scroll(event, view) {
        // Scrolling moves the link away from the stationary pointer.
        if (event.target !== view.scrollDOM) return
        scrolled.add(view)
        if (hasHoverTooltips(view.state)) {
          view.dispatch({ effects: closeHoverTooltips })
        }
      },
    }),
    tooltips({
      parent,
      position: 'absolute',
      tooltipSpace(view) {
        const el = view.scrollDOM
        const { left, top } = el.getBoundingClientRect()
        // The header is outside the scroll area, including when it has a notice.
        return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight }
      },
    }),
  ]
}
