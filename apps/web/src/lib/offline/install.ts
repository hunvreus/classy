// Precaching every editor, viewer and grammar competes with the first note.
// Other routes and slow connections still need the full offline cache.
let afterEditorPaint: (() => void) | undefined

export function editorReady() {
  afterEditorPaint?.()
}

export function scheduleOfflineInstall() {
  if (!('serviceWorker' in navigator)) return

  const timeout = window.setTimeout(install, 3000)
  window.addEventListener('pagehide', install)
  let frame = 0
  afterEditorPaint = () => {
    afterEditorPaint = undefined
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(install) })
  }

  function install() {
    afterEditorPaint = undefined
    window.clearTimeout(timeout)
    cancelAnimationFrame(frame)
    window.removeEventListener('pagehide', install)
    void navigator.serviceWorker.register('/sw.js').catch(error => console.warn('Offline install failed', error))
  }
}
