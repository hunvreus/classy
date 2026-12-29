export const accountCleared = 'classy-account-cleared'
export const accountKey = 'classy-offline-account'
export const recentKey = (owner: string) => 'classy-recent-' + owner
export const draftKey = (owner: string, note = '') => 'classy-draft-' + owner + ':' + note
export const uploadsCacheName = (owner: string) => 'classy-uploads-' + owner
export const noteTextPath = (note: string) => '/offline/text/' + note

export function accountId() {
  try {
    return localStorage.getItem(accountKey)
  } catch {
    return null
  }
}

export function recent(owner: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(recentKey(owner)) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

// Serialize index updates across tabs. Never hold the lock during network requests.
let pending = Promise.resolve()
export function withCacheLock(run: () => Promise<void>) {
  if (navigator.locks) return navigator.locks.request('classy-recent-notes', run)
  const next = pending.then(run)
  pending = next.catch(() => undefined)
  return next
}
