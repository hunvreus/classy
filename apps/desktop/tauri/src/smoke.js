;(async () => {
  const invoke = (action, input = {}) => window.__TAURI__.core.invoke('settings', { action, input })
  const wait = () => new Promise((resolve) => setTimeout(resolve, 200))
  let device
  try {
    const { items, user, provider } = await invoke('spaces')
    if (provider || !document.getElementById('directory') || document.getElementById('selection'))
      throw Error('Expected a whole workspace in an ordinary folder in an unsigned build')
    const workspace = WORKSPACE_ID
    if (!items.some((item) => item.id === workspace)) throw Error('Missing workspace')
    try {
      await invoke('connect', { workspace, selection: 'folder', mode: 'local', owner: user, label: 'Subset' })
      throw Error('Selective connection accepted')
    } catch (error) {
      if (!String(error).includes('whole workspace')) throw error
    }
    try {
      await invoke('connect', { workspace, mode: 'onDemand', owner: user, label: 'Unsigned' })
      throw Error('Unsigned Finder connection accepted')
    } catch (error) {
      if (!String(error).includes('On-demand sync isn’t available')) throw error
    }
    const result = await invoke('connect', { workspace, mode: 'local', owner: user, name: 'Replica', label: 'Smoke' })
    device = result.config.folders[0].device
    async function ready() {
      for (let i = 0; i < 60; i++) {
        const { states } = await invoke('status')
        if (states[device] === 'Watching') return
        await wait()
      }
      throw Error('Watcher did not start ' + JSON.stringify((await invoke('status')).states))
    }
    await ready()
    const local = await invoke('simulate_missing')
    let issue
    for (let i = 0; i < 60; i++) {
      issue = (await invoke('status')).issues[device]
      if (issue) break
      await wait()
    }
    if (issue?.kind !== 'missing') throw Error('Expected missing note, got ' + (issue?.kind ?? 'no issue'))
    if (issue.local !== local) throw Error(`Expected missing path ${local}, got ${issue.local}`)
    await invoke('recover', { device, choice: 'restore', receipt: issue.receipt })
    await ready()
    try {
      await invoke('connect', { workspace, mode: 'local', owner: user, name: 'Duplicate', label: 'Duplicate' })
      throw Error('Duplicate connection accepted')
    } catch (error) {
      if (!String(error).includes('Already connected')) throw error
    }
    await invoke('simulate_upload')
    await invoke('publish', { device })
    await ready()
    await invoke('sync', { device })
    await ready()
    const paused = await invoke('toggle', { device })
    if (paused.states[device] !== 'Paused') throw Error('Could not pause')
    await invoke('toggle', { device })
    await ready()
    await invoke('disconnect', { device })
    device = undefined
    if ((await invoke('status')).config.folders.length) throw Error('Still connected')
    await invoke('finish', true)
  } catch (error) {
    if (device) await invoke('disconnect', { device }).catch(() => {})
    await invoke('finish', String(error))
  }
})()
