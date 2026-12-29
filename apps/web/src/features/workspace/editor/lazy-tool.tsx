import { useEffect, useLayoutEffect, useState, type ComponentType } from 'react'

// A rejected import can stay failed for the lifetime of the page. Keep the
// editor mounted, including when the tool has its own CodeMirror widget root.
export function lazyTool<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: string | ComponentType<NoInfer<P>>,
  interrupt?: (props: NoInfer<P>) => void,
) {
  let loaded: ComponentType<P> | undefined
  const Unavailable = typeof fallback === 'string'
    ? () => <div role="alert" className="max-w-xs p-2 text-sm">{fallback}</div>
    : fallback

  return function EditorTool(props: P) {
    const [Tool, setTool] = useState(() => loaded)
    // A new gesture while the chunk downloads supersedes the original focus request.
    useLayoutEffect(() => {
      if (Tool || !interrupt) return
      const events = ['keydown', 'pointerdown', 'beforeinput']
      const cancel = () => interrupt(props)
      for (const event of events) document.addEventListener(event, cancel, true)
      return () => {
        for (const event of events) document.removeEventListener(event, cancel, true)
      }
    }, [Tool, props])
    useEffect(() => {
      if (Tool) return
      let active = true
      void load().then(component => {
        loaded = component
        if (active) setTool(() => component)
      }, () => {
        if (active) setTool(() => Unavailable)
      })
      return () => { active = false }
    }, [Tool])
    return Tool ? <Tool {...props} /> : null
  }
}
