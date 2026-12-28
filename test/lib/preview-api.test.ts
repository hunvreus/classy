// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPreviewCache } from '@classy/contracts/preview'
import { fetchImagePreview, fetchLinkPreview } from '@/lib/editor/preview-api'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('remote previews', () => {
  it('evicts the least recently used preview without reviving old metadata', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const cache = createPreviewCache<string>(2)
    cache.set('a', 'A')
    cache.set('b', 'B')
    now.mockReturnValue(100_000)
    expect(cache.get('a')).toBe('A')
    cache.set('c', 'C')
    expect(cache.get('b')).toBeUndefined()
    now.mockReturnValue(300_001)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('c')).toBe('C')
  })

  it('shares simultaneous requests, refreshes stale titles and retries missing links', async () => {
    const url = 'https://example.org/story'
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ url, title: 'Story' }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ url, title: 'Revised' }))
    const pair = await Promise.all([fetchLinkPreview(url), fetchLinkPreview(url)])
    expect(pair[0]).toEqual(pair[1])
    expect(await fetchLinkPreview(url)).toMatchObject({ title: 'Story' })
    expect(fetch).toHaveBeenCalledTimes(1)

    now.mockReturnValue(300_001)
    expect(await fetchLinkPreview(url)).toEqual({ url, unavailable: 'Link not found' })
    expect(await fetchLinkPreview(url)).toMatchObject({ title: 'Revised' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('refreshes image dimensions and handles an image removed after the first hover', async () => {
    const url = 'https://example.org/cover.png'
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ url }))
    let available = true
    vi.stubGlobal('Image', class {
      naturalWidth = 160
      naturalHeight = 90
      onload?: () => void
      onerror?: () => void
      set src(_value: string) {
        if (available) this.onload?.()
        else this.onerror?.()
      }
    })
    expect(await fetchImagePreview(url)).toMatchObject({ width: 160, height: 90 })
    expect(await fetchImagePreview(url)).toMatchObject({ width: 160 })
    expect(fetch).toHaveBeenCalledTimes(1)
    now.mockReturnValue(300_001)
    available = false
    expect(await fetchImagePreview(url)).toBeNull()
    available = true
    expect(await fetchImagePreview(url)).toMatchObject({ width: 160 })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('limits the wait for metadata and lets the next hover recover', async () => {
    const url = 'https://example.org/slow'
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
      .mockResolvedValueOnce(Response.json({ url, description: 'Available' }))
    expect(await fetchLinkPreview(url)).toEqual({ url, unavailable: 'Preview unavailable' })
    expect(fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
    expect(await fetchLinkPreview(url)).toMatchObject({ description: 'Available' })
  })
})
