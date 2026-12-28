const TTL_MS = 30_000

type CacheEntry<T> = {
  expiresAt: number
  value: T
}

let sessionEntry: CacheEntry<unknown> | null = null
const workspaceEntries = new Map<string, CacheEntry<unknown>>()

export function readRouteSession<T>() {
  return readEntry<T>(sessionEntry)
}

export function writeRouteSession<T>(value: T) {
  if (!isBrowser()) {
    return
  }

  sessionEntry = entry(value)
}

export function readRouteWorkspace<T>(workspaceHandle: string) {
  return readEntry<T>(workspaceEntries.get(workspaceHandle) ?? null)
}

export function writeRouteWorkspace<T>(workspaceHandle: string, value: T) {
  if (!isBrowser()) {
    return
  }

  workspaceEntries.set(workspaceHandle, entry(value))
}

export function clearRouteWorkspace(workspaceHandle: string) {
  if (!isBrowser()) {
    return
  }

  workspaceEntries.delete(workspaceHandle)
}

function readEntry<T>(cacheEntry: CacheEntry<unknown> | null) {
  if (!cacheEntry || !isBrowser() || cacheEntry.expiresAt <= Date.now()) {
    return null
  }

  return cacheEntry.value as T
}

function entry<T>(value: T): CacheEntry<T> {
  return {
    expiresAt: Date.now() + TTL_MS,
    value,
  }
}

function isBrowser() {
  return typeof window !== 'undefined'
}
