import { useCallback, useRef, useState } from 'react'

export type ScrollChange = (scrolled: boolean) => void

// Observe the pane itself so nested scroll areas never affect its borders.
export function watchScroll(element: HTMLElement, onChange: ScrollChange) {
  let scrolled = false
  function update() {
    const next = element.scrollTop > 0
    if (next === scrolled) return
    scrolled = next
    onChange(next)
  }
  update()
  element.addEventListener('scroll', update, { passive: true })
  return () => {
    element.removeEventListener('scroll', update)
    if (scrolled) onChange(false)
  }
}

export function useScrollRef(onChange: ScrollChange) {
  const ref = useRef<HTMLDivElement>(null)
  const attach = useCallback((element: HTMLDivElement | null) => {
    ref.current = element
    if (!element) return
    const stop = watchScroll(element, onChange)
    return () => {
      ref.current = null
      stop()
    }
  }, [onChange])
  return [ref, attach] as const
}

export function useSidebarScroll() {
  const [contentScrolled, setContentScrolled] = useState(false)
  const [moreBelow, setMoreBelow] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const attachContent = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    contentRef.current = element
    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = element
      const overflow = scrollHeight - clientHeight
      setContentScrolled(scrollTop > 0)
      // Scroll offsets can be fractional or negative during WebKit overscroll.
      setMoreBelow(overflow > 0 && Math.ceil(scrollTop) < overflow)
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    // The viewport and the list can change height independently of scrolling.
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    return () => {
      contentRef.current = null
      observer.disconnect()
      element.removeEventListener('scroll', update)
    }
  }, [])
  return { contentScrolled, contentRef, attachContent, moreBelow }
}
