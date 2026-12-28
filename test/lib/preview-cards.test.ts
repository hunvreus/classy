// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'

import { fetchLocalImagePreview } from '@/lib/editor/preview-api'
import { listenForPreviews } from '@/lib/files/viewer'
import { createMediaPreviewShell, createEntryPreviewShell, createImagePreviewShell, createLinkPreviewShell } from '@/lib/editor/preview-cards'

describe('preview cards', () => {
  it.each(['audio', 'video'] as const)('keeps %s controls outside the open-file link', kind => {
    const card = createMediaPreviewShell(kind)
    card.setLoaded({ label: 'Clip', description: 'Clip', url: '/api/workspaces/a/files/b/content' })
    const player = card.dom.querySelector(kind)!
    expect(player.closest('a')).toBeNull()
    const open = vi.fn()
    const stop = listenForPreviews('space', open)
    try {
      player.click()
      expect(open).not.toHaveBeenCalled()
      card.dom.querySelector('a')!.click()
      expect(open).toHaveBeenCalledWith('/space/files/b')
    } finally {
      stop()
    }
  })

  it('intercepts only plain clicks and clears the previous file action when reusing a card', () => {
    const preview = createEntryPreviewShell('pdf')
    preview.setLoaded({ url: '/api/workspaces/a/files/b/content', label: 'File.pdf', description: '' })
    const link = preview.dom.querySelector('a')!
    const open = vi.fn()
    const stop = listenForPreviews('space', open)
    try {
      for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
        const event = new PointerEvent('click', { ...init, cancelable: true })
        link.onclick?.(event)
        expect(event.defaultPrevented).toBe(false)
      }
      expect(open).not.toHaveBeenCalled()
      link.click()
      expect(open).toHaveBeenCalledWith('/space/files/b')
      preview.setLoaded({ url: 'https://example.org/file.pdf', label: 'File.pdf', description: '' })
      expect(link.onclick).toBeNull()
      expect(link.target).toBe('_blank')
    } finally {
      stop()
    }
  })

  it('resolves a replaced image again on the next hover', async () => {
    const target = { workspaceId: 'a', noteId: 'b', url: './image.png' }
    const file = (id: string) => Response.json({ renderUrl: '/api/workspaces/a/files/' + id + '/content', mimeType: 'image/png' })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(file('old')).mockResolvedValueOnce(file('new'))
    vi.stubGlobal('Image', class {
      onload?: () => void
      set src(_value: string) { this.onload?.() }
    })
    try {
      expect((await fetchLocalImagePreview(target))?.url).toContain('/old/')
      expect((await fetchLocalImagePreview(target))?.url).toContain('/new/')
    } finally {
      fetch.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('keeps image previews in the loading state until the image loads', () => {
    const shell = createImagePreviewShell()

    shell.setLoaded({
      alt: 'ronan-yellow.jpg',
      meta: 'JPG · 407 KB · 1200 × 800',
      url: '/missing.jpg',
    })

    const image = shell.dom.querySelector<HTMLImageElement>('.cm-mediaPreviewImage')
    expect(image).not.toBeNull()
    expect(image?.hidden).toBe(true)
    expect(shell.dom.querySelector('.cm-previewLoadingLine-image')).not.toBeNull()
    expect(shell.dom.querySelector('.cm-previewLoadingLine-meta')).not.toBeNull()
    expect(shell.dom.textContent).not.toContain('JPG · 407 KB')

    image?.dispatchEvent(new Event('load'))

    expect(image?.hidden).toBe(false)
    expect(shell.dom.querySelector('.cm-previewLoadingLine-image')).toBeNull()
    expect(shell.dom.textContent).toContain('JPG · 407 KB')
  })

  it('uses an internal arrow on files and an external arrow on links', () => {
    const pdf = createEntryPreviewShell('pdf')
    pdf.setLoaded({ url: '/api/workspaces/a/files/b/content', label: 'File.pdf', description: '' })
    expect(pdf.dom.querySelector('.cm-linkPreviewIcon')?.getAttribute('data-symbol')).toBe('arrow-right-02')
    const link = createLinkPreviewShell()
    link.setLoaded({ url: 'https://example.org', title: 'Example', favicon: null, description: null })
    expect(link.dom.querySelector('.cm-linkPreviewIcon')?.getAttribute('data-symbol')).toBe('arrow-up-right-01')
  })

  it('ignores a late load from an image that has been replaced', () => {
    const card = createImagePreviewShell()
    card.setLoaded({ alt: null, meta: 'first', url: '/first.png' })
    const previous = card.dom.querySelector('img')!
    card.setLoaded({ alt: null, meta: 'second', url: '/second.png' })
    const next = card.dom.querySelector('img')!
    previous.dispatchEvent(new Event('error'))
    next.dispatchEvent(new Event('load'))
    previous.dispatchEvent(new Event('load'))
    expect(card.dom.textContent).toBe('second')
    expect(card.dom.querySelector('.cm-mediaPreviewIcon')?.getAttribute('data-symbol')).toBe('arrow-right-02')
  })

  it('shows a compact fallback when an image fails', () => {
    const shell = createImagePreviewShell()

    shell.setLoaded({
      alt: 'ronan-yellow.jpg',
      meta: 'JPG · 407 KB · 1200 × 800',
      url: '/missing.jpg',
    })

    const image = shell.dom.querySelector<HTMLImageElement>('.cm-mediaPreviewImage')
    expect(image).not.toBeNull()

    image?.dispatchEvent(new Event('error'))

    const frame = shell.dom.querySelector<HTMLElement>('.cm-mediaPreviewFrame')

    expect(shell.dom.querySelector('.cm-mediaPreviewImage')).toBeNull()
    expect(frame?.hidden).toBe(true)
    expect(shell.dom.querySelector('.cm-previewFallbackContent [data-symbol=image-off]')).not.toBeNull()
    expect(shell.dom.querySelector('.cm-previewFallbackContent')?.textContent).toBe("Can't load image")
  })
})
