export type LinkPreview = {
  url: string
  title: string | null
  description: string | null
  favicon: string | null
}

export type ImageMeta = {
  url: string
  contentType: string | null
  bytes: number | null
  format: string | null
}

// A default favicon alone does not give a card any content.
export function hasLinkContent(preview: LinkPreview) {
  return Boolean(preview.title?.trim() || preview.description?.trim())
}

const ttl = 5 * 60 * 1000

export function createPreviewCache<T>(limit: number) {
  const entries = new Map<string, { value: T; expiresAt: number }>()
  return {
    get(url: string) {
      const entry = entries.get(url)
      if (!entry) return
      entries.delete(url)
      if (entry.expiresAt <= Date.now()) return
      // Refresh recency without extending the lifetime of a frequently viewed card.
      entries.set(url, entry)
      return entry.value
    },
    set(url: string, value: T) {
      entries.delete(url)
      entries.set(url, { value, expiresAt: Date.now() + ttl })
      if (entries.size > limit) {
        const oldest = entries.keys().next()
        if (!oldest.done) entries.delete(oldest.value)
      }
    },
  }
}
