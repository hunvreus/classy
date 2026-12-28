type Handler = { core: { invoke<T>(name: string, args: Record<string, unknown>): Promise<T> } }

export function invoke<T>(name: string, action: string, input: unknown = {}) {
  return (window as Window & { __TAURI__?: Handler }).__TAURI__!.core.invoke<T>(name, { action, input })
}

export function controls(action: string, input?: unknown) {
  return invoke<void>('controls', action, input)
}
