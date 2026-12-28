import { accountId, recent, withCacheLock } from './storage'

export const mediaCacheName = 'classy-active-media'
const maxMedia = 64 * 1024 * 1024

// Call under the cache lock. An asset may belong to several recent notes.
export async function pruneMedia(notes: string[], refreshed?: { id: string; urls: Set<string> }) {
  const assets = await caches.open(mediaCacheName)
  let used = 0
  for (const request of [...(await assets.keys())].reverse()) {
    const copy = await assets.match(request)
    if (!copy) continue
    const owners = copy.headers.get('X-Classy-Notes')?.split(',') ?? []
    const keep = owners.filter(
      (id) => notes.includes(id) && (id !== refreshed?.id || refreshed.urls.has(new URL(request.url).pathname)),
    )
    const size = Number(copy.headers.get('X-Classy-Size'))
    if (!keep.length || used + size > maxMedia) {
      await assets.delete(request)
      continue
    }
    used += size
    if (keep.length !== owners.length) {
      const headers = new Headers(copy.headers)
      headers.set('X-Classy-Notes', keep.join(','))
      await assets.put(request, new Response(copy.body, { headers }))
    }
  }
}

async function storeAsset(noteId: string, url: string, source: Headers, blob: Blob, active: () => boolean) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  await withCacheLock(async () => {
    if (!active()) return
    const assets = await caches.open(mediaCacheName)
    const previous = await assets.match(url)
    const owners = new Set(previous?.headers.get('X-Classy-Notes')?.split(',') ?? [])
    if (owners.has(noteId) && previous?.headers.get('X-Classy-Digest') === fingerprint) return
    owners.add(noteId)
    const headers = new Headers(source)
    headers.set('X-Classy-Notes', [...owners].join(','))
    headers.set('X-Classy-Digest', fingerprint)
    headers.set('X-Classy-Size', String(blob.size))
    if (!active()) return
    await assets.put(url, new Response(blob, { headers }))
  })
}

export async function cacheMedia(owner: string, noteId: string, urls: Set<string>) {
  const active = () => accountId() === owner && recent(owner).includes(noteId)
  let remaining = maxMedia
  for (const url of urls) {
    if (!active()) return
    if (!remaining) break
    const result = await fetch(url, { headers: { 'X-Classy-Account': owner } }).catch(() => null)
    if (!result) continue
    if (result.status === 401) return 'unauthorized'
    // This tab may not be controlled by the service worker yet. A denied
    // asset must be evicted even if another note still references its URL.
    if (result.status === 403 || result.status === 404) {
      await withCacheLock(async () => {
        if (!active()) return
        const assets = await caches.open(mediaCacheName)
        await assets.delete(url)
      })
      continue
    }
    if (!result.ok || result.redirected || !active()) continue
    if (Number(result.headers.get('Content-Length')) > remaining) {
      await result.body?.cancel()
      continue
    }
    const blob = await result.blob()
    if (blob.size > remaining) continue
    remaining -= blob.size
    await storeAsset(noteId, url, result.headers, blob, active)
  }
  await withCacheLock(async () => {
    if (active()) await pruneMedia(recent(owner), { id: noteId, urls })
  })
}
