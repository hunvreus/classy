import type { EmbedTarget } from '@/lib/editor/link-format'
import { clearOffline } from './cache'
import { downloadMedia, maxMedia, mediaCacheName, type MediaDownload } from './media'
import { accountId, recent } from './storage'

const raster = /^image\/(avif|bmp|gif|jpeg|png|webp)$/
export type NoteImages = ReturnType<typeof noteImages>

// One navigation owns these bytes. Reopening a note always checks access
// again. SVG and external URLs keep the browser's native image protections.
export function noteImages(owner: string, workspace: string, targets: () => EmbedTarget[]) {
  const images = new Map<string, { version: string; download: Promise<MediaDownload> }>()
  let remaining = maxMedia

  async function download(url: string): Promise<MediaDownload> {
    // Firefox can bypass the service worker for a conditional request.
    // Offline, let the worker serve its normal cached response.
    const prior = navigator.onLine && 'caches' in window && recent(owner).length
      ? await caches.open(mediaCacheName).then(cache => cache.match(url)).catch(() => undefined) : undefined
    if (accountId() !== owner) throw new Error('Account changed')
    const tag = prior?.headers.get('ETag')
    const { response } = await downloadMedia(owner, url, tag)
    if (response.status === 401) await clearOffline(owner)
    // Some browsers omit implicit revalidation. Only an authorized 304 for
    // the exact version we hold can stand in for a successful transfer.
    const validated = response.status === 304 && tag && response.headers.get('ETag') === tag
    const source = validated && prior ? prior : response
    if (!source.ok || source.redirected) return { response: source }
    if (!raster.test(source.headers.get('Content-Type')?.split(';')[0] ?? '')) throw new Error('Unexpected image type')
    const blob = await source.blob()
    if (accountId() !== owner) throw new Error('Account changed')
    return { response: source, blob }
  }

  function read(file: EmbedTarget) {
    const { url, updatedAt } = file
    if (!updatedAt || !raster.test(file.contentType ?? '') || file.local ||
        url !== '/api/workspaces/' + workspace + '/files/' + file.id + '/content' || !/^[\w-]+$/.test(file.id)) return
    if (accountId() !== owner) return
    const prior = images.get(url)
    if (prior?.version === updatedAt) return prior.download
    const pending = download(url)
    const discard = () => {
      if (images.get(url)?.download === pending) images.delete(url)
    }
    images.set(url, { version: updatedAt, download: pending })
    void pending.then(({ blob }) => {
      if (!blob || blob.size > remaining) discard()
      else remaining -= blob.size
    }, discard)
    return pending
  }

  return {
    preview(file: EmbedTarget) {
      // An undefined result falls back to a native request without an account header.
      const current = accountId()
      if (current && current !== owner) return Promise.reject(new Error('Account changed'))
      return read(file)?.then(({ blob }) => {
        if (!blob || accountId() !== owner) throw new Error('Image unavailable')
        return blob
      })
    },
    offline(url: string) {
      const file = targets().find(target => target.url === url)
      return file && read(file)
    },
  }
}
