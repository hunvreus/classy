import { markdownLinkAt } from './references'
import { getHttpErrorDisplay } from '@/lib/http'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { resolveWorkspaceFile } from '@/lib/files/api'
import { openFilePreview, openNotePreview } from '@/lib/files/viewer'
import { toast } from 'sonner'
import { resolveEditorLink, type WikilinkTarget } from './link-format'
import type { EditorPreviewPreferences } from '@/lib/user/config'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import {
  fetchImagePreview,
  fetchLocalImagePreview,
  fetchLinkPreview,
  formatImagePreviewMeta,
} from '@/lib/editor/preview-api'
import { hasPrimaryModifier } from '@/lib/editor/modifiers'
import { createPreviewCardTooltip, previewHover, workspacePreview } from '@/lib/editor/preview-tooltip'

type EditorPreviewOptions = {
  previews: EditorPreviewPreferences
  targets: () => WikilinkTarget[]
  folder?: string
  localFileContext: { noteId: string; workspaceId: string }
}

function targetAt(view: EditorView, pos: number) {
  const link = markdownLinkAt(view.state, pos)
  if (!link) return
  const url = normalizeUrl(link.url.replace(/^<|>$/g, ''))
  if (!url) return
  return {
    ...link,
    url,
    local: isLocalHref(url),
    image: link.image || (link.bare && isLikelyImageUrl(url)),
  }
}

export function editorPreviewExtension(options: EditorPreviewOptions): Extension {
  const { folder, targets, localFileContext, previews } = options
  return [
    previewHover((view, pos) => {
      const target = targetAt(view, pos)
      if (!target) return null
      if (target.image) {
        if (!previews.files) return null
        const load = target.local
          ? fetchLocalImagePreview({ ...target, ...localFileContext })
          : fetchImagePreview(target.url)
        return createPreviewCardTooltip({
          fallback: 'Image not found',
          load: load.then(data => data && { alt: target.alt, meta: formatImagePreviewMeta(data), url: data.url }),
          range: target,
          type: 'image',
        })
      }
      if (target.local) {
        return workspacePreview({ ...target, label: target.url, isEmbed: false }, targets(), folder, previews, localFileContext.noteId)
      }
      if (!previews.links) return null
      return createPreviewCardTooltip({
        fallback: 'Preview unavailable',
        load: fetchLinkPreview(target.url),
        range: target,
        type: 'link',
      })
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!hasPrimaryModifier(event)) return false
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos == null) return false
        const target = targetAt(view, pos)
        if (!target) return false
        const entry = target.local && resolveEditorLink(targets(), target.url, folder, localFileContext.noteId)
        if (entry) {
          if (entry.kind === 'file') openFilePreview(entry.id)
          else openNotePreview(entry.url)
        } else {
          void openPreviewUrl(target.url, localFileContext)
        }
        event.preventDefault()
        return true
      },
    }),
  ]
}

async function openPreviewUrl(url: string, context: EditorPreviewOptions['localFileContext']) {
  if (!isLocalHref(url)) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]
  if (extension && fileTypeForExtension(extension.toLowerCase())) {
    try {
      const file = await resolveWorkspaceFile({ ...context, href: url })
      openFilePreview(file.id)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      const { title, description, requestId } = getHttpErrorDisplay(error)
      toast.error(title, { description: requestId ? description + ' Request ID: ' + requestId : description })
    }
    return
  }
  toast.error(extension && !/^(md|markdown)$/i.test(extension) ? 'File not found.' : 'Note not found.')
}

function normalizeUrl(url: string) {
  url = url.trim()
  if (!url || /[\u0000-\u001f]/.test(url)) return null
  const normalized = /^(https?:)?\/\//i.test(url) ? url.replace(/^\/\//, 'https://') : url
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(normalized)?.[0]?.toLowerCase()

  if (scheme && scheme !== 'http:' && scheme !== 'https:') {
    return null
  }

  if (!URL.canParse(normalized, "https://classy.invalid/")) return null
  return normalized
}

function isLocalHref(url: string) {
  return !/^(https?:)?\/\//i.test(url) && !/^[a-z][a-z0-9+.-]*:/i.test(url)
}

function isLikelyImageUrl(url: string) {
  return /\.(avif|gif|jpe?g|png|svg|webp)(?:[?#].*)?$/i.test(url)
}
