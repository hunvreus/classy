import { createPreviewCache, hasLinkContent, type ImageMeta, type LinkPreview } from '@classy/contracts/preview'
import { resolveWorkspaceFile } from '@/lib/files/api'

export type { LinkPreview }

export type ImagePreview = ImageMeta & {
  width: number
  height: number
}

export type LinkResult = LinkPreview | { url: string; unavailable: string }

const metadataTimeout = 10_000

export const fetchLinkPreview = previewLoader(loadLinkPreview, result => !('unavailable' in result))
export const fetchImagePreview = previewLoader(loadImagePreview, result => result !== null)

function previewLoader<T>(load: (url: string) => Promise<T>, usable: (result: T) => boolean) {
  const cache = createPreviewCache<T>(100)
  const pending = new Map<string, Promise<T>>()

  return (url: string) => {
    const cached = cache.get(url)
    if (cached !== undefined) return Promise.resolve(cached)
    const active = pending.get(url)
    if (active) return active

    const request = load(url).then(result => {
      if (usable(result)) cache.set(url, result)
      return result
    }).finally(() => pending.delete(url))
    pending.set(url, request)
    return request
  }
}

type LocalImagePreviewTarget = {
  url: string
  noteId: string
  workspaceId: string
}

function fetchMetadata(kind: 'link' | 'image', url: string) {
  return fetch(`/api/preview?kind=${kind}&url=${encodeURIComponent(url)}`, {
    signal: AbortSignal.timeout(metadataTimeout),
  })
}

async function loadLinkPreview(url: string): Promise<LinkResult> {
  try {
    const response = await fetchMetadata('link', url)
    if (response.status === 404) return { url, unavailable: 'Link not found' }
    if (response.ok) {
      const preview = await response.json() as LinkPreview
      if (hasLinkContent(preview)) return preview
    }
  } catch {
    // A network error does not tell us whether the URL exists.
  }
  return { url, unavailable: 'Preview unavailable' }
}

async function loadImagePreview(url: string): Promise<ImagePreview | null> {
  const [meta, dimensions] = await Promise.all([fetchImageMeta(url), loadImageDimensions(url)])
  if (!dimensions) return null
  return {
    ...dimensions,
    url: meta?.url || url,
    contentType: meta?.contentType ?? null,
    bytes: meta?.bytes ?? null,
    format: meta?.format ?? null,
  }
}

export async function fetchLocalImagePreview(target: LocalImagePreviewTarget): Promise<ImagePreview | null> {
  // The resolver shares in-flight requests. A path can refer to a new file on the next hover.
  const file = await resolveWorkspaceFile({
    href: target.url,
    noteId: target.noteId,
    workspaceId: target.workspaceId,
  }).catch(() => null)
  if (!file) return null
  const dimensions = await loadImageDimensions(file.renderUrl)
  if (!dimensions) return null
  return {
    ...dimensions,
    url: file.renderUrl,
    contentType: file.mimeType,
    bytes: file.size,
    format: file.mimeType.split('/').at(1)?.toUpperCase() ?? null,
  }
}

export function formatImagePreviewMeta(preview: ImagePreview) {
  const parts = [
    preview.format,
    preview.bytes == null ? null : formatBytes(preview.bytes),
    `${preview.width} × ${preview.height}`,
  ]

  return parts.filter(Boolean).join(' · ')
}

async function fetchImageMeta(url: string): Promise<ImageMeta | null> {
  try {
    const response = await fetchMetadata('image', url)
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

function loadImageDimensions(url: string) {
  return new Promise<{ width: number; height: number } | null>((resolve) => {
    const image = new Image()
    const timeoutId = window.setTimeout(() => resolve(null), 5000)

    image.onload = () => {
      window.clearTimeout(timeoutId)
      resolve({ width: image.naturalWidth, height: image.naturalHeight })
    }

    image.onerror = () => {
      window.clearTimeout(timeoutId)
      resolve(null)
    }

    image.src = url
  })
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
