import { ArrowRight, ArrowUpRight, FileNotFound, ImageOff, Unlink } from '@/components/icons'
import type { LinkResult, LinkPreview } from './preview-api'
import { entryIcon } from '@/lib/workspace/file-icons'
import { editorIcon } from './icon'
import { openFilePreview, openNotePreview } from '@/lib/files/viewer'

export type ImageCardData = {
  url: string
  meta: string
  alt: string | null
}

export type EntryCardData = {
  url: string
  label: string
  description: string
}

export type PreviewShell = {
  dom: HTMLElement
  setLoading: () => void
  setFallback: (message: string) => void
}

function createLoadingLine(kind: 'title' | 'description' | 'image' | 'meta') {
  const line = document.createElement('div')
  line.dataset.slot = 'skeleton'
  line.className = 'animate-pulse rounded-md bg-muted cm-previewLoadingLine cm-previewLoadingLine-' + kind
  return line
}

function createTextPreview(kind: 'link' | EntryPreview) {
  const card = document.createElement('a')
  const tooltip = createPreviewRoot(card, 'link')
  const icon = editorIcon(kind === 'link' ? ArrowUpRight : ArrowRight, 'cm-linkPreviewIcon')

  function fallback(message: string, url?: string) {
    updateCardState(card, 'fallback', () => {
      resetCardLink(card)
      if (url) setCardLink(card, url, '_blank', 'noreferrer')
      card.replaceChildren(createFallbackContent(kind, message))
    })
  }

  return {
    dom: tooltip,
    setLoading() {
      updateCardState(card, 'loading', () => {
        resetCardLink(card)
        card.replaceChildren(createTextLoadingContent(kind), icon)
      })
    },
    setFallback: fallback,
    show(url: string, body: HTMLElement) {
      updateCardState(card, 'loaded', () => {
        if (kind === 'page') {
          setCardLink(card, url, '_self')
          card.onclick = event => {
            if (!isPlainClick(event)) return
            const destination = new URL(card.href, window.location.origin)
            if (destination.origin !== window.location.origin) return
            event.preventDefault()
            openNotePreview(destination.pathname + destination.search + destination.hash)
          }
        } else {
          setCardLink(card, url, '_blank', 'noreferrer')
        }
        card.replaceChildren(body, icon)
      })
    },
  }
}

export function createLinkPreviewShell() {
  const preview = createTextPreview('link')
  return {
    ...preview,
    setLoaded(data: LinkResult) {
      if ('unavailable' in data) preview.setFallback(data.unavailable, data.url)
      else preview.show(data.url, createLinkBody(data))
    },
  }
}

export function createEntryPreviewShell(kind: EntryPreview) {
  const preview = createTextPreview(kind)
  return {
    ...preview,
    setLoaded(data: EntryCardData) {
      preview.show(data.url, createEntryBody(kind, data))
    },
  }
}

export function createImagePreviewShell() {
  const preview = createMediaPreview('image')
  return {
    ...preview,
    setLoaded(data: ImageCardData) {
      const image = document.createElement('img')
      image.className = 'cm-mediaPreviewImage'
      image.alt = data.alt || ''
      image.hidden = true
      preview.setLoading()
      preview.frame.append(image)
      image.onload = () => {
        if (image.parentNode !== preview.frame) return
        image.hidden = false
        preview.show(data.url, image, data.meta)
      }
      image.onerror = () => {
        if (image.parentNode === preview.frame) preview.setFallback("Can't load image")
      }
      image.src = data.url
    },
  }
}

export function createMediaPreviewShell(kind: 'audio' | 'video') {
  const preview = createMediaPreview(kind)
  return {
    ...preview,
    setLoaded(data: EntryCardData) {
      const media = createMediaBody(kind, data)
      media.onerror = () => {
        if (media.parentNode === preview.frame) preview.setFallback("Can't preview " + kind)
      }
      preview.show(data.url, media, data.description)
    },
  }
}

function createPreviewRoot(card: HTMLElement, kind: 'link' | 'media') {
  const tooltip = document.createElement('div')
  tooltip.className = 'cm-' + kind + 'PreviewTooltip'
  card.className = 'cm-' + kind + 'PreviewCard'
  tooltip.append(card)
  return tooltip
}

function createMediaPreview(kind: 'image' | 'audio' | 'video') {
  // Native player controls must sit outside the link that opens the file.
  const link = document.createElement('a')
  const card = kind === 'image' ? link : document.createElement('div')
  const tooltip = createPreviewRoot(card, 'media')
  const frame = document.createElement('div')
  frame.className = kind === 'audio' ? 'cm-mediaPreviewAudioFrame' : 'cm-mediaPreviewFrame'
  const footer = kind === 'image' ? document.createElement('div') : link
  footer.className = 'cm-mediaPreviewFooter'
  const meta = document.createElement('div')
  meta.className = 'cm-mediaPreviewMeta'
  const icon = (external = false) => editorIcon(external ? ArrowUpRight : ArrowRight, 'cm-mediaPreviewIcon')
  card.append(frame, footer)

  return {
    dom: tooltip,
    frame,
    setLoading() {
      updateCardState(card, 'loading', () => {
        resetCardLink(link)
        frame.hidden = false
        frame.dataset.state = 'loading'
        frame.replaceChildren(createLoadingLine(kind === 'audio' ? 'description' : 'image'))
        meta.replaceChildren(createLoadingLine('meta'))
        footer.replaceChildren(meta, icon())
      })
    },
    setFallback(message: string) {
      updateCardState(card, 'fallback', () => {
        resetCardLink(link)
        frame.hidden = true
        frame.dataset.state = 'fallback'
        frame.replaceChildren()
        footer.replaceChildren(createFallbackContent(kind === 'image' ? 'image' : 'file', message))
      })
    },
    show(url: string, media: HTMLElement, description: string) {
      updateCardState(card, 'loaded', () => {
        setCardLink(link, url, '_blank', 'noreferrer')
        frame.hidden = false
        frame.dataset.state = 'loaded'
        frame.replaceChildren(media)
        meta.textContent = description
        footer.replaceChildren(meta, icon(/^https?:/i.test(url)))
      })
    },
  }
}

function isPlainClick(event: MouseEvent) {
  return !event.defaultPrevented && event.button === 0 &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

function setCardLink(card: HTMLAnchorElement, href: string, target: string, rel?: string) {
  card.href = href
  card.target = target
  card.onclick = null
  const file = /^\/api\/workspaces\/[\w-]+\/files\/([\w-]+)\/content$/.exec(href)
  if (file) {
    card.removeAttribute('target')
    card.onclick = (event) => {
      if (!isPlainClick(event)) return
      event.preventDefault()
      openFilePreview(file[1])
    }
  }

  if (rel) card.rel = rel
  else card.removeAttribute('rel')
}

function resetCardLink(card: HTMLAnchorElement) {
  card.removeAttribute('href')
  card.removeAttribute('rel')
  card.removeAttribute('target')
  card.onclick = null

  if (card.dataset.state === 'closed') {
    delete card.dataset.state
  }
}

function updateCardState(card: HTMLElement, state: 'loading' | 'loaded' | 'fallback', update: () => void) {
  const before = card.getBoundingClientRect()
  update()
  card.dataset.previewState = state

  if (!card.isConnected || before.width === 0 || before.height === 0 || prefersReducedMotion()) {
    return
  }

  const after = card.getBoundingClientRect()
  if (after.width === 0 || after.height === 0) return
  if (before.width === after.width && before.height === after.height) return

  card.style.width = `${before.width}px`
  card.style.height = `${before.height}px`
  card.style.overflow = 'hidden'

  window.requestAnimationFrame(() => {
    card.style.width = `${after.width}px`
    card.style.height = `${after.height}px`

    window.setTimeout(() => {
      card.style.removeProperty('width')
      card.style.removeProperty('height')
      card.style.removeProperty('overflow')
    }, 140)
  })
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function createLinkBody(data: LinkPreview) {
  const header = document.createElement('div')
  header.className = 'cm-linkPreviewHeader'
  header.append(createFaviconNode(data.favicon))

  const body = document.createElement('div')
  body.className = 'cm-linkPreviewBody'

  const title = document.createElement('div')
  title.className = 'cm-linkPreviewTitle'
  title.textContent = data.title || data.url

  const description = document.createElement('div')
  description.className = 'cm-linkPreviewDescription'
  description.textContent = data.description || 'No description available'

  body.append(title, description)
  header.append(body)
  return header
}

function createMediaBody(kind: 'audio' | 'video', data: EntryCardData) {
  const media = document.createElement(kind)
  media.controls = true
  media.src = data.url
  media.preload = 'metadata'
  media.className = kind === 'audio' ? 'cm-audioPreviewPlayer' : 'cm-videoPreviewPlayer'
  return media
}

type EntryPreview = 'page' | 'file' | 'pdf'

function createEntryHeader(kind: EntryPreview, name?: string) {
  const header = document.createElement('div')
  header.className = 'cm-linkPreviewHeader'
  const Icon = entryIcon({
    kind: kind === 'page' ? 'note' : 'file',
    extension: kind === 'pdf' ? 'pdf' : undefined,
    name,
  })
  header.append(editorIcon(Icon, 'cm-linkPreviewLeadingIcon'))
  return header
}

function createEntryBody(kind: EntryPreview, data: EntryCardData) {
  const header = createEntryHeader(kind, data.label)
  const fallback = { page: 'No additional content', pdf: 'PDF document', file: 'File' }

  const body = document.createElement('div')
  body.className = 'cm-linkPreviewBody'

  const title = document.createElement('div')
  title.className = 'cm-linkPreviewTitle'
  title.textContent = data.label

  const description = document.createElement('div')
  description.className = 'cm-linkPreviewDescription'
  description.textContent = data.description || fallback[kind]

  body.append(title, description)
  header.append(body)
  return header
}

function createTextLoadingContent(kind: 'link' | EntryPreview) {
  const loading = document.createElement('div')
  loading.className = 'cm-previewLoadingContent'
  loading.dataset.kind = kind

  const body = document.createElement('div')
  body.className = 'cm-linkPreviewBody'
  body.append(createLoadingLine('title'), createLoadingLine('description'))

  const header = kind === 'link' ? document.createElement('div') : createEntryHeader(kind)
  if (kind === 'link') header.append(createFaviconNode(null))
  header.classList.add('cm-linkPreviewHeader', 'cm-previewLoadingLine-header')
  header.append(body)
  loading.append(header)
  return loading
}

function createFallbackContent(kind: 'link' | 'image' | EntryPreview, message: string) {
  const fallback = document.createElement('div')
  fallback.className = 'cm-previewFallbackContent'
  const Icon = kind === 'image' ? ImageOff : kind === 'link' ? Unlink : FileNotFound
  const text = document.createElement('span')
  text.textContent = message
  fallback.append(editorIcon(Icon), text)
  return fallback
}

function createFaviconNode(favicon: string | null) {
  if (favicon) {
    const image = document.createElement('img')
    image.className = 'cm-linkPreviewFavicon'
    image.src = favicon
    image.alt = ''
    image.onerror = () => {
      image.onerror = null
      image.replaceWith(createFaviconNode(null))
    }
    return image
  }

  const placeholder = document.createElement('div')
  placeholder.className = 'cm-linkPreviewFaviconPlaceholder'
  return placeholder
}
