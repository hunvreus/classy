const LAST_APP_PATH_KEY = 'classy-last-app-path'

export function loadLastAppPath(storage: Storage | null = getSessionStorage()) {
  if (!storage) {
    return null
  }

  try {
    const value = storage.getItem(LAST_APP_PATH_KEY)
    return isValidAppPath(value) ? value : null
  } catch {
    return null
  }
}

export function saveLastAppPath(path: string, storage: Storage | null = getSessionStorage()) {
  if (!storage || !isValidAppPath(path)) {
    return
  }

  try {
    storage.setItem(LAST_APP_PATH_KEY, path)
  } catch {
    // Best-effort navigation memory should not affect app behavior.
  }
}

export function replaceLastAppPathWorkspaceHandle(
  previousHandle: string,
  nextHandle: string,
  storage: Storage | null = getSessionStorage(),
) {
  if (!storage || previousHandle === nextHandle) {
    return
  }

  const current = loadLastAppPath(storage)
  const next = replaceWorkspaceHandle(current, previousHandle, nextHandle)
  if (!next) {
    return
  }

  saveLastAppPath(next, storage)
}

export function isInternalPath(value: string) {
  return value.startsWith('/') && !value.startsWith('//') && !/[\\\t\r\n]/.test(value)
}

function isValidAppPath(value: string | null): value is string {
  return value !== null && isInternalPath(value) && !/^\/settings(?:[/?#]|$)/.test(value)
}

export function replaceWorkspaceHandle(path: string | null, previousHandle: string, nextHandle: string) {
  if (!path) {
    return null
  }

  const match = path.match(/^\/([^/?#]+)(.*)$/)
  if (!match) return null
  try {
    if (decodeURIComponent(match[1]) !== previousHandle) return null
  } catch {
    return null
  }

  return `/${encodeURIComponent(nextHandle)}${match[2] ?? ''}`
}

function getSessionStorage() {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

// Preload only known workspace routes. Keep the original href, including search
// and hash, for the actual navigation.
export function workspaceRoute(href: string) {
  if (!isValidAppPath(href)) return null
  const [path] = href.split(/[?#]/, 1)
  const parts = path.split('/').filter(Boolean)
  if (!parts.length || parts.length > 3) return null

  let workspaceHandle: string
  let id: string | undefined
  try {
    workspaceHandle = decodeURIComponent(parts[0])
    id = parts[2] && decodeURIComponent(parts[2])
  } catch {
    return null
  }

  const section = parts[1]
  if (!section) return { to: '/$workspaceHandle', params: { workspaceHandle } } as const
  if (section === 'trash' && !id) return { to: '/$workspaceHandle/trash', params: { workspaceHandle } } as const
  if (!id) return null
  switch (section) {
    case 'notes': return { to: '/$workspaceHandle/notes/$noteId', params: { workspaceHandle, noteId: id } } as const
    case 'folders': return { to: '/$workspaceHandle/folders/$folderId', params: { workspaceHandle, folderId: id } } as const
    case 'files': return { to: '/$workspaceHandle/files/$fileId', params: { workspaceHandle, fileId: id } } as const
    default: return null
  }
}
