import { ViewPlugin, WidgetType, type EditorView } from '@codemirror/view'
import { Plus } from '@/components/icons'
import { canEdit } from './helpers'
import { editorIcon } from './icon'
import { positionAt } from './tables'
import { tableEdit } from './table-commands'

type Axis = 'row' | 'column'

function control() {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'md-table-add'
  button.append(editorIcon(Plus, '', 14))
  button.onmousedown = event => event.preventDefault()
  return button
}

function insert(view: EditorView, node: Element, axis: Axis, column?: number) {
  if (!canEdit(view.state) || !view.contentDOM.contains(node)) return
  const at = positionAt(view.state, view.posAtDOM(node))
  if (!at) return
  const col = axis === 'row' ? 0 : Math.max(0, column ?? at.table.separator.length - 1)
  const action = axis === 'row' ? 'Insert row below' : column === -1 ? 'Insert column left' : 'Insert column right'
  const spec = tableEdit(view.state, { ...at, col }, action)
  if (spec) view.dispatch(spec)
  view.focus()
}

// Keep the two append actions in the tab order, without a tab stop at every divider.
export class TableAdd extends WidgetType {
  constructor(readonly axis: Axis) {
    super()
  }
  eq(other: TableAdd) {
    return other.axis === this.axis
  }
  toDOM(view: EditorView) {
    const button = control()
    button.classList.add('md-add-' + this.axis)
    button.setAttribute('aria-label', 'Add ' + this.axis)
    button.onkeydown = event => {
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) button.click()
    }
    button.onclick = () => insert(view, button, this.axis)
    return button
  }
}

type Divider = {
  grid: Element
  row: Element
  // The column to the left of the divider. -1 is the table's left edge.
  column?: number
  append: boolean
}

// Measure rendered lines only. A wrapped row can be taller than its neighbors,
// and a long table can start hundreds of rows above CodeMirror's viewport.
function nearest(grids: HTMLCollection, event: PointerEvent) {
  const { clientX: x, clientY: y } = event
  const touch = event.pointerType === 'touch'
  const reach = touch ? 22 : 14
  let best: Divider | undefined
  let distance = Infinity
  function consider(edge: Divider, left: number, top: number) {
    const delta = (x - left) ** 2 + (y - top) ** 2
    if (delta < distance) {
      best = edge
      distance = delta
    }
  }
  for (const grid of grids) {
    const box = grid.getBoundingClientRect()
    if (x < box.left - reach || y < box.top - reach || x > box.right + reach || y > box.bottom + reach) continue
    if (Math.abs(x - box.left) <= reach) {
      for (const row of grid.getElementsByClassName('md-table-row')) {
        const { bottom } = row.getBoundingClientRect()
        if (Math.abs(y - bottom) <= (touch ? 24 : 20)) {
          consider({ grid, row, append: !row.nextElementSibling }, box.left, bottom)
        }
      }
    }
    if (Math.abs(y - box.top) > reach) continue
    const row = grid.querySelector('.md-table-header')
    if (!row) continue
    const cells = row.getElementsByClassName('md-table-cell')
    if (Math.abs(x - box.left) <= reach) {
      consider({ grid, row, column: -1, append: false }, box.left, box.top)
    }
    for (let column = 0; column < cells.length; column++) {
      const edge = cells[column].getBoundingClientRect().right
      if (Math.abs(x - edge) <= (touch ? 26 : 22)) {
        consider({ grid, row, column, append: column === cells.length - 1 }, edge, box.top)
      }
    }
  }
  return best
}

export const tableControls = ViewPlugin.define(view => {
  const scroller = view.scrollDOM
  const grids = view.contentDOM.getElementsByClassName('md-table-editable')
  const controller = new AbortController()
  const capture = { capture: true, signal: controller.signal }
  const button = control()
  button.tabIndex = -1
  let active: (Divider & { scrollLeft: number; scrollTop: number }) | undefined
  // A touch can change the scrollbar gutter without resizing the editor itself.
  const resize = new ResizeObserver(() => {
    if (active) position(measure(active))
  })

  function hide() {
    if (!active) return
    active = undefined
    resize.disconnect()
    button.remove()
  }

  function scrolled() {
    return active && (scroller.scrollLeft !== active.scrollLeft || scroller.scrollTop !== active.scrollTop)
  }

  function measure({ grid, row, column }: Divider) {
    if (!view.contentDOM.contains(row)) return null
    const box = grid.getBoundingClientRect()
    const cell = column != null && column >= 0 ? row.getElementsByClassName('md-table-cell')[column] : null
    const viewport = scroller.getBoundingClientRect()
    return {
      left: (cell ? cell.getBoundingClientRect().right : box.left) - viewport.left + scroller.scrollLeft,
      top: (column == null ? row.getBoundingClientRect().bottom : box.top) - viewport.top + scroller.scrollTop,
      length: column == null ? box.width : box.height,
    }
  }

  function position(rect: ReturnType<typeof measure>) {
    if (!rect) return hide()
    button.style.left = rect.left + 'px'
    button.style.top = rect.top + 'px'
    button.style.setProperty('--divider-length', rect.length + 'px')
    if (!button.isConnected) scroller.append(button)
  }

  function show(event: PointerEvent) {
    if (!canEdit(view.state)) return hide()
    const edge = nearest(grids, event)
    if (!edge) return hide()
    if (edge.row === active?.row && edge.column === active.column && !scrolled()) return
    if (edge.grid !== active?.grid) {
      resize.disconnect()
      resize.observe(edge.grid)
    }
    active = { ...edge, scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop }
    const rect = measure(edge)
    const axis = edge.column == null ? 'row' : 'column'
    button.setAttribute('aria-label', (edge.append ? 'Add ' : 'Insert ') + axis)
    button.dataset.border = axis === 'row'
      ? edge.append ? 'bottom' : 'top'
      : edge.column === -1 ? 'left' : 'right'
    position(rect)
  }

  button.onclick = () => {
    const edge = active
    hide()
    if (edge) insert(view, edge.row, edge.column == null ? 'row' : 'column', edge.column)
  }
  scroller.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || (event.target instanceof Node && button.contains(event.target))) return
    if (event.buttons) hide()
    else show(event)
  }, capture)
  scroller.ownerDocument.addEventListener('pointerdown', event => {
    if (!(event.target instanceof Node) || button.contains(event.target)) return
    hide()
    if (event.pointerType !== 'touch' || !event.isPrimary || !scroller.contains(event.target)) return
    show(event)
    if (active) {
      event.stopPropagation()
      event.preventDefault()
    }
  }, capture)
  scroller.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch') hide()
  }, { signal: controller.signal })
  // A queued scroll event can arrive after the next pointer move.
  scroller.addEventListener('scroll', event => {
    if (event.target !== scroller || scrolled()) hide()
  }, capture)
  scroller.addEventListener('keydown', hide, capture)
  return {
    update(update) {
      if (!active) return
      if (update.docChanged || !canEdit(update.state)) return hide()
      if (update.geometryChanged) {
        const edge = active
        view.requestMeasure({
          read: () => measure(edge),
          write: rect => { if (edge === active) position(rect) },
        })
      }
    },
    destroy() {
      hide()
      controller.abort()
    },
  }
})
