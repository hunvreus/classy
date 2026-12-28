const version = 'classy-static-' + BUILD_ID
const assets = PRECACHE
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(assets)))
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('classy-static-') && key !== version) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})
async function cached(name, key) {
  try {
    const cache = await caches.open(name)
    return await cache.match(key)
  } catch {
    return undefined
  }
}

async function fetchMedia(request) {
  const name = 'classy-active-media'
  let response
  try {
    response = await fetch(request)
  } catch {
    return await cached(name, request) ?? Response.error()
  }
  // A failed eviction must never replace a server denial with cached bytes.
  if ([401, 403, 404].includes(response.status)) {
    await caches.open(name).then(cache => cache.delete(request)).catch(() => undefined)
  }
  return response
}

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (/^\/api\/workspaces\/[\w-]+\/files\/[\w-]+\/content$/.test(url.pathname) && !url.search) {
    event.respondWith(fetchMedia(request))
    return
  }
  if (url.pathname.startsWith('/api/')) return
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => await cached(version, '/') ?? Response.error()))
  } else if (assets.includes(url.pathname)) {
    event.respondWith(cached(version, url.pathname).then(copy => copy ?? fetch(request)))
  }
})
