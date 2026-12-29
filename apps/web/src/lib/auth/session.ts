import { toast } from 'sonner'
import { fetchJson } from '@/lib/http'
import { clearClassyLocalStorage } from '@/lib/browser-storage'
import { clearOffline } from '@/lib/offline/cache'
import { accountId, draftKey, uploadsCacheName } from '@/lib/offline/storage'

async function confirmDiscard(owner: string) {
  try {
    const drafts = Object.keys(localStorage).some(key => key.startsWith(draftKey(owner)))
    const queue = 'caches' in window && await caches.open(uploadsCacheName(owner))
    if (!drafts && (!queue || !(await queue.keys()).length)) return true
    return window.confirm('This device has pending changes. Sign out and discard unsynced edits and uploads?')
  } catch {
    return window.confirm('Unable to check for unsynced edits and uploads. Sign out and discard pending changes?')
  }
}

// The native menu must be able to end a session even if an optional sign-in chunk is unavailable.
export async function signOut(destination: string) {
  const owner = accountId()
  if (owner && !await confirmDiscard(owner)) return
  if (owner !== accountId()) return
  const result = await fetchJson<{ success: boolean }>('/api/auth/sign-out', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    redirect: 'error',
  }).catch(() => null)
  if (result?.success !== true) {
    toast.error('Unable to sign out. Check your connection.')
    return
  }
  await leaveSession(destination, owner, { discard: true })
}

async function removeUploads(owner: string) {
  if ('caches' in window) await caches.delete(uploadsCacheName(owner))
}

// Revocation signs the user out without discarding recoverable work. Only
// explicit sign-out may clear drafts and uploads for the departing account.
export async function leaveSession(destination: string, owner: string | null, { discard = false } = {}) {
  if (owner !== accountId()) return
  const results = await Promise.allSettled([
    clearOffline(owner),
    discard && owner && removeUploads(owner),
  ])
  if (results.some(result => result.status === 'rejected')) console.warn('Could not remove all offline files.')
  const active = accountId()
  if (active && owner !== active) return
  if (discard) clearClassyLocalStorage(undefined, owner)

  // Recreate the desktop view so Back cannot restore an authenticated document.
  const desktop = window as Window & { classySignedOut?: () => Promise<void> }
  if (destination === '/login' && desktop.classySignedOut) {
    try {
      await desktop.classySignedOut()
      return
    } catch {
      // A closing webview can drop the IPC reply. The web fallback is safe either way.
    }
  }
  window.location.replace(destination)
}
