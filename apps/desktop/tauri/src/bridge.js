// This is injected into the top frame before the shared React app loads.
;(() => {
  if (window !== window.top || location.origin !== __CLASSY_ORIGIN__) return
  const invoke = (input) => window.__TAURI__.core.invoke('desktop', { input, ticket: __CLASSY_TICKET__ })
  // A fast upload can finish before the first IPC call completes.
  let pending = Promise.resolve()
  window.classyPendingWork = value => {
    const send = () => invoke({ action: 'pendingWork', value })
    pending = pending.then(send, send)
    return pending
  }
  window.classyNativeAbout = __CLASSY_NATIVE_ABOUT__
  window.classyDownload = (name, text) => invoke({ action: 'download', name, text })
  window.classyAbout = () => invoke({ action: 'about' })
  window.classyServerName = () => invoke({ action: 'serverName' })
  window.classyManageHosts = () => invoke({ action: 'server' })
  window.classyLocal = (command) => invoke({ action: 'local', command })
  window.classySync = (workspace) => invoke({ action: 'sync', workspace })
  window.classySyncStatus = (workspace) => invoke({ action: 'status', workspace })
  // A new private webview may have no storage yet. Carry just the theme across sign-out.
  const theme = __CLASSY_LOGIN_THEME__
  if (theme && location.pathname === '/login' && !localStorage.getItem('classy:theme')) {
    localStorage.setItem('classy:theme', theme)
  }
  window.classySignedOut = () => invoke({ action: 'signedOut', theme: localStorage.getItem('classy:theme') })
  window.classyDesktopSignIn = {
    postMessage({ action, provider, challenge }) {
      return invoke({ action: action === 'cancel' ? 'cancel' : 'signIn', provider, challenge })
        .catch(error => { throw new Error(String(error)) })
    },
  }
  // Native drops carry paths. Forward only the position until the user agrees to share the files.
  let target
  const transfer = new DataTransfer()
  transfer.items.add(new File([], 'item'))
  const dispatch = (node, type, dataTransfer, clientX, clientY) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX, clientY })
    node.dispatchEvent(event)
    return event.defaultPrevented
  }
  window.addEventListener('classy-drag', async ({ detail: [type, x, y] }) => {
    const left = (x || 0) / devicePixelRatio
    const top = (y || 0) / devicePixelRatio
    const node = type === 'dragleave' ? null : document.elementFromPoint(left, top)
    if (target && target !== node) dispatch(target, 'dragleave', transfer, left, top)
    target = node
    if (!node) {
      if (type === 'drop') await invoke({ action: 'openDrop' }).catch(() => {})
      return
    }
    const accepted = dispatch(node, 'dragover', transfer, left, top)
    if (type !== 'drop') return
    target = null
    dispatch(node, 'dragleave', transfer, left, top)
    try {
      if (!accepted) {
        await invoke({ action: 'openDrop' })
        return
      }
      const files = await invoke({ action: 'upload' })
      if (!files) return
      if (files.error) throw files.error
      const data = new DataTransfer()
      for (const { name, bytes } of files) {
        data.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], name))
      }
      if (!node.isConnected) throw 'failed'
      dispatch(node, 'drop', data, left, top)
    } catch (error) {
      window.dispatchEvent(new CustomEvent('classy-drop-error', { detail: String(error) }))
    }
  })

  let dark
  const ready = () => {
    const current = document.documentElement.classList.contains('dark')
    if (dark === current) return
    dark = current
    void invoke({ action: 'ready', dark })
  }
  // A redirected HTML login page can finish loading without ever mounting the Classy client.
  document.addEventListener('DOMContentLoaded', () => {
    if (!document.getElementById('root')) {
      observer.disconnect()
      void invoke({ action: 'incompatible' })
    }
  }, { once: true })
  const observer = new MutationObserver(() => {
    const root = document.getElementById('root')
    if (!root?.firstElementChild || root.querySelector('.startup')) return
    // Keep the bundled label until the form shows the saved name or falls back to the address.
    if (root.querySelector('[data-desktop-sign-in] footer button[aria-busy=true]')) return
    observer.disconnect()
    // Wait for a painted frame. Hidden WebKit views may defer animation frames until shown.
    let announced = false
    const announce = () => {
      if (announced) return
      announced = true
      ready()
      new MutationObserver(ready).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    }
    requestAnimationFrame(() => requestAnimationFrame(announce))
    setTimeout(announce, 80)
  })
  observer.observe(document, { subtree: true, childList: true })
})()
