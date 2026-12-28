import type { PointerEvent } from 'react'

// Float the live row so form controls, chips and unsaved input keep their exact appearance.
export function dragProperty(event: PointerEvent<HTMLButtonElement>, drop: (index: number) => void) {
  if (!event.isPrimary || event.button !== 0) return
  event.preventDefault()
  const handle: HTMLButtonElement = event.currentTarget
  const table = handle.closest<HTMLElement>('.cm-properties')!
  const scroller = table.closest<HTMLElement>('.cm-scroller')!
  const rows = Array.from(table.querySelectorAll<HTMLElement>('.cm-property-row:not([data-draft], [data-missing])'))
  const start = rows.findIndex(row => row.contains(handle))
  const active = rows[start]
  const top = table.getBoundingClientRect().top
  const boxes = rows.map(row => row.getBoundingClientRect())
  const height = boxes[start].height
  const { pointerId, clientY } = event
  let y = clientY
  let target = start
  let frame = 0
  const listeners = new AbortController()
  const options = { signal: listeners.signal }

  function draw() {
    const bounds = scroller.getBoundingClientRect()
    const edge = y < bounds.top + 28 ? y - bounds.top - 28 : Math.max(0, y - bounds.bottom + 28)
    if (edge) scroller.scrollTop += Math.max(-12, Math.min(12, edge / 3))
    const delta = y - clientY + top - table.getBoundingClientRect().top
    const { top: origin, bottom } = boxes[start]
    target = start
    for (const [i, box] of boxes.entries()) {
      if (i < start && origin + delta < box.top + box.height / 2) target = Math.min(target, i)
      if (i > start && bottom + delta > box.top + box.height / 2) target = i
    }
    rows.forEach((row, i) => {
      const shift = i < start && i >= target ? height : i > start && i <= target ? -height : 0
      row.style.translate = '0 ' + (i === start ? delta : shift) + 'px'
    })
    const slot = target > start ? boxes[target].bottom - height : boxes[target].top
    table.style.setProperty('--drop-top', slot - top + 'px')
    frame = edge ? requestAnimationFrame(draw) : 0
  }

  function finish(commit: boolean) {
    listeners.abort()
    cancelAnimationFrame(frame)
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
    table.removeAttribute('data-reordering')
    table.style.removeProperty('--drop-top')
    active.removeAttribute('data-dragging')
    rows.forEach(row => row.style.removeProperty('translate'))
    if (commit && start !== target) drop(target)
  }

  handle.setPointerCapture(pointerId)
  handle.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return
    y = e.clientY
    if (!active.hasAttribute('data-dragging')) {
      if (Math.abs(y - clientY) < 4) return
      active.setAttribute('data-dragging', '')
      table.setAttribute('data-reordering', '')
    }
    if (!frame) frame = requestAnimationFrame(draw)
  }, options)
  handle.addEventListener('pointerup', e => {
    if (e.pointerId !== pointerId) return
    if (frame) {
      cancelAnimationFrame(frame)
      y = e.clientY
      draw()
    }
    finish(true)
  }, options)
  // Capture can be lost if a concurrent edit replaces the row.
  document.addEventListener('lostpointercapture', e => {
    if (e.pointerId === pointerId) finish(false)
  }, options)
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish(false)
    }
  }, { ...options, capture: true })
}
