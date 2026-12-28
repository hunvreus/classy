import type { LinkResult } from './preview-api'
import { resolveEditorLink, type EmbedTarget, type WikilinkTarget } from './link-format'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { isBlockedContext } from './helpers'
import { hoverAfterScroll } from './tooltips'
import { hoverTooltip, type EditorView, type HoverTooltipSource, type Tooltip } from '@codemirror/view'

import {
  createImagePreviewShell,
  createEntryPreviewShell,
  createLinkPreviewShell,
  createMediaPreviewShell,
  type EntryCardData,
  type ImageCardData,
  type PreviewShell,
} from '@/lib/editor/preview-cards'

export function previewHover(source: HoverTooltipSource) {
  return hoverTooltip((view, pos, side) => {
    if (view.state.selection.ranges.some(range => !range.empty)) return null
    if (hoverAfterScroll(view) || previewBlocked(view) || isBlockedContext(view.state, pos)) return null
    return source(view, pos, side)
  }, { hoverTime: 300, hideOnChange: true })
}

function previewBlocked(view: EditorView) {
  const { linkEditor, inlineTools } = view.dom.dataset
  return Boolean(linkEditor || inlineTools || view.dom.querySelector('.cm-image-embed:hover, .cm-file-embed:hover, .cm-editorBubbleMenu:hover'))
}

type PreviewRange = {
  from: number
  to: number
}

export type PreviewSpec =
  | {
      fallback: string
      load: Promise<ImageCardData | null>
      type: 'image'
    }
  | {
      fallback: string
      load: Promise<LinkResult | null>
      type: 'link'
    }
  | {
      fallback: string
      load: Promise<EntryCardData | null>
      type: 'page' | 'audio' | 'video' | 'file' | 'pdf'
    }

export function workspacePreview(
  match: PreviewRange & { label: string; isEmbed: boolean },
  targets: WikilinkTarget[],
  folder: string | undefined,
  previews: { files: boolean; notes: boolean },
  noteId?: string,
) {
  const target = resolveEditorLink(targets, match.label, folder, noteId)
  if (target?.kind === 'file') {
    return previews.files ? createPreviewCardTooltip({ ...filePreviewSpec(target), range: match }) : null
  }
  const ext = /\.([^./]+)$/.exec(match.label)?.[1].toLowerCase()
  if (!target && (match.isEmbed || (ext && ext !== 'md'))) {
    if (!previews.files) return null
    const image = ext ? fileTypeForExtension(ext)?.preview === 'image' : match.isEmbed
    return createPreviewCardTooltip({
      fallback: image ? 'Image not found' : 'File not found',
      load: Promise.resolve(null),
      range: match,
      type: image ? 'image' : 'file',
    })
  }
  if (!previews.notes) return null
  return createPreviewCardTooltip({
    fallback: 'Note not found',
    load: Promise.resolve(target ? {
      description: formatNotePreviewDescription(target),
      label: target.label,
      url: target.url,
    } : null),
    range: match,
    type: 'page',
  })
}

function formatNotePreviewDescription(target: WikilinkTarget) {
  const location = target.path.trim()
  const updated = formatUpdatedAt(target.updatedAt)
  if (!location) return updated ?? ''
  return updated ? `${location} · ${updated}` : location
}

function formatUpdatedAt(value: string | null | undefined) {
  if (!value) return null

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null

  const now = new Date()
  const dateDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayDelta = Math.round((nowDay - dateDay) / 86_400_000)

  if (dayDelta === 0) return 'Updated today'
  if (dayDelta === 1) return 'Updated yesterday'
  if (dayDelta > 1 && dayDelta < 7) return `Updated ${dayDelta}d ago`

  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
  }
  if (date.getFullYear() !== now.getFullYear()) {
    options.year = 'numeric'
  }

  return `Updated ${date.toLocaleDateString(undefined, options)}`
}

export function filePreviewSpec(file: EmbedTarget & { description?: string }): PreviewSpec {
  const { label, url, contentType } = file
  const extension = label.split('.').at(-1)?.toLowerCase()
  const kind = extension && fileTypeForExtension(extension, contentType)?.preview
  if (contentType?.startsWith('image/') || kind === 'image') {
    return { type: 'image', fallback: "Can't load image", load: Promise.resolve({ alt: label, meta: label, url }) }
  }
  const load = Promise.resolve({ label, url, description: file.description ?? file.path })
  if (!file.local && (kind === 'audio' || kind === 'video')) {
    return { type: kind, fallback: "Can't preview " + kind, load }
  }
  return { type: contentType === 'application/pdf' ? 'pdf' : 'file', fallback: "Can't find file", load }
}

export function createPreviewCardTooltip(spec: PreviewSpec & { range: PreviewRange }): Tooltip {
  return {
    pos: spec.range.from,
    end: spec.range.to,
    above: true,
    arrow: false,
    create: () => createPreviewCard(spec),
  }
}

export function createPreviewCard(spec: PreviewSpec) {
  if (spec.type === 'image') return createTypedPreviewCard(spec, createImagePreviewShell)
  if (spec.type === 'link') return createTypedPreviewCard(spec, createLinkPreviewShell)
  const type = spec.type
  return type === 'audio' || type === 'video'
    ? createTypedPreviewCard(spec, () => createMediaPreviewShell(type))
    : createTypedPreviewCard(spec, () => createEntryPreviewShell(type))
}

function createTypedPreviewCard<T>(
  spec: { fallback: string; load: Promise<T | null> },
  createShell: () => PreviewShell & { setLoaded: (data: T) => void },
) {
  const shell = createShell()
  let disposed = false
  let openingFrame = 0
  shell.setLoading()

  void spec.load.catch(() => null).then((data) => {
    if (disposed) return
    if (!data) {
      shell.setFallback(spec.fallback)
      return
    }

    shell.setLoaded(data)
  })

  return {
    dom: shell.dom,
    offset: { x: 0, y: 8 },
    positioned() {
      if (shell.dom.dataset.state === 'open') return
      openingFrame = window.requestAnimationFrame(() => {
        shell.dom.dataset.state = 'open'
        openingFrame = 0
      })
    },
    destroy() {
      if (openingFrame) {
        window.cancelAnimationFrame(openingFrame)
        openingFrame = 0
      }
      disposed = true
    },
  }
}
