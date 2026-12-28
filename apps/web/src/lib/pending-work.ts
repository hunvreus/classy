import { desktop } from './desktop'

let count = 0
let noteChanges = 0

// Uploads can finish in the background. Unstored edits need the current view.
export function hasPendingNoteWork() {
  return noteChanges > 0
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = ''
}

function notify(pending: boolean) {
  void desktop()?.classyPendingWork?.(pending).catch(() => console.warn('Could not update the quit warning.'))
}

// Replacing a native webview bypasses beforeunload. Keep both warnings in
// sync for work that would be lost, excluding drafts already saved on disk.
export function protectPendingWork(scope: 'note' | 'upload') {
  if (scope === 'note') noteChanges++
  if (++count === 1) {
    window.addEventListener('beforeunload', warn)
    notify(true)
  }
  let active = true
  return () => {
    if (!active) return
    active = false
    if (scope === 'note') noteChanges--
    if (--count === 0) {
      window.removeEventListener('beforeunload', warn)
      notify(false)
    }
  }
}
