import { createRoot, type Root } from 'react-dom/client'
import type { ReactNode } from 'react'

const roots = new WeakMap<HTMLElement, Root>()

export function renderWidget(host: HTMLElement, content: ReactNode) {
  const root = roots.get(host) ?? createRoot(host)
  roots.set(host, root)
  root.render(content)
}

export function destroyWidget(host: HTMLElement) {
  const root = roots.get(host)
  roots.delete(host)
  if (root) queueMicrotask(() => root.unmount())
}
