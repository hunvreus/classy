import { toast } from 'sonner'
import type { WorkspaceUploadResult } from '@/lib/uploads/api'
import { uploadFeedback } from '@/lib/uploads/feedback'
import { accountId, uploadsCacheName } from './storage'

export async function queueUpload(workspace: string, folder: string | null, files: File[]) {
  const owner = accountId()
  if (!owner || !navigator.locks || !('caches' in window)) throw new Error('Offline storage unavailable')
  const cache = await caches.open(uploadsCacheName(owner))
  const body = new FormData()
  body.set('destinationFolderId', folder ?? '')
  for (const file of files) body.append('files', file)
  await cache.put('/api/workspaces/' + workspace + '/uploads?queue=' + crypto.randomUUID(), new Response(body))
}

export async function drainUploads() {
  const owner = accountId()
  if (!owner || !navigator.onLine || !navigator.locks || !('caches' in window)) return
  const name = uploadsCacheName(owner)
  await navigator.locks.request(name, async () => {
    if (owner !== accountId()) return
    const cache = await caches.open(name)
    for (const key of await cache.keys()) {
      if (owner !== accountId()) return
      if (new URL(key.url).pathname.startsWith('/offline/attachments/')) continue
      await processUpload(owner, cache, key, 'send')
    }
  })
}

// Call with this account's upload lock. A toast may outlive the session or
// the cached file, so a click reacquires the lock and reads the entry again.
async function processUpload(owner: string, cache: Cache, key: Request, action: 'send' | 'retry' | 'discard'): Promise<void> {
  const copy = await cache.match(key)
  if (!copy || owner !== accountId()) return
  const id = 'classy-sending-' + key.url
  const onClick = (choice: 'retry' | 'discard') => () => {
    const name = uploadsCacheName(owner)
    return navigator.locks.request(name, async () => {
      if (owner === accountId()) await processUpload(owner, await caches.open(name), key, choice)
    }).catch(review)
  }
  const cancel = { label: 'Discard', onClick: onClick('discard') }
  function review() {
    if (owner !== accountId()) return
    toast.warning('Upload status uncertain. Check the destination before retrying.', {
      id, duration: Infinity, cancel, action: { label: 'Retry', onClick: onClick('retry') },
    })
  }

  if (action !== 'discard') {
    // The upload endpoint has no idempotency key. Never resend a request
    // with an unknown outcome without an explicit retry.
    if (action === 'send' && localStorage.getItem(id)) return review()
    try {
      const body = await copy.formData()
      if (owner !== accountId()) return
      localStorage.setItem(id, owner)
      const result = await fetch(key.url, { method: 'POST', headers: { 'X-Classy-Account': owner }, body })
      if (!result.ok) return review()
      const report = await result.json() as WorkspaceUploadResult
      if (owner !== accountId()) return
      if (report.counts.skipped || report.counts.warnings) {
        const { title, description } = uploadFeedback(report)
        toast.warning(title, {
          id, duration: Infinity, cancel,
          description: [description, 'Your local copies were retained.'].filter(Boolean).join(' '),
        })
        return
      }
    } catch {
      return review()
    }
  }

  await cache.delete(key)
  localStorage.removeItem(id)
  if (action !== 'discard' && owner === accountId()) toast.success('Offline files uploaded')
}
