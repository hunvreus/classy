import { lazyRouteComponent } from '@tanstack/react-router'

export const NoteContent = lazyRouteComponent(() => import('./note-content'))

export function preloadNote() {
  return NoteContent.preload?.()
}
