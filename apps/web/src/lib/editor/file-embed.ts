import { syntaxTree } from '@codemirror/language'
import { EditorSelection, Facet, StateEffect } from '@codemirror/state'
import type { TargetRange } from './inline-actions'
import { canEdit } from '@/lib/editor/helpers'
import { sameEmbed, type EmbedTarget } from './link-format'
import { editorIcon } from './icon'
import { ArrowRight, Copy, ImageOff, Trash2 } from '@/components/icons'
import { buttonVariants } from '@/components/ui/button'
import { closeHoverTooltips, EditorView, WidgetType } from '@codemirror/view'
import { copyToClipboard } from '@/features/workspace/notes/export'
import { filePath, openFilePreview } from '@/lib/files/viewer'

const embedActions = [
  { kind: 'copy', label: 'Copy file link', icon: Copy },
  { kind: 'remove', label: 'Remove embed', icon: Trash2 },
] as const

export const hoverImage = StateEffect.define<TargetRange | null>()

export const loadImage = Facet.define<(file: EmbedTarget) => Promise<Blob> | undefined>()
export const resolveImage = Facet.define<(href: string) => EmbedTarget | undefined>()

// CodeMirror can retain a DOM node while replacing its WidgetType instance.
const loads = new WeakMap<HTMLElement, AbortController>()

function beginLoad(wrapper: HTMLElement) {
  const controller = new AbortController()
  loads.set(wrapper, controller)
  return controller.signal
}

export function isImageEmbed(file: EmbedTarget | undefined) {
  // Unresolved images still own their Markdown range and all image interactions.
  return !file || file.contentType?.startsWith('image/')
}

export class FileEmbed extends WidgetType {
  constructor(
    readonly file: EmbedTarget | undefined,
    readonly alt: string,
    readonly source: string,
    readonly href: string,
    readonly writable: boolean,
  ) {
    super()
  }

  eq(other: FileEmbed) {
    return (
      sameEmbed(this.file, other.file) &&
      other.alt === this.alt &&
      other.source === this.source &&
      other.href === this.href &&
      other.writable === this.writable
    )
  }

  updateDOM(wrapper: HTMLElement, _view: EditorView, previous: this) {
    const image = wrapper.firstElementChild
    if (!this.file || this.href !== previous.href || !sameEmbed(this.file, previous.file) ||
        !(image instanceof HTMLImageElement)) return false
    image.alt = this.alt
    wrapper.draggable = this.writable
    wrapper.setAttribute('aria-label', 'Select image ' + (this.alt || this.file.label))
    return true
  }

  toDOM(view: EditorView) {
    const { file } = this
    const measure = () => view.requestMeasure()
    const wrapper = document.createElement('span')
    wrapper.draggable = this.writable
    if (!file || isImageEmbed(file)) {
      wrapper.className = 'cm-image-embed'
      wrapper.tabIndex = 0
      wrapper.setAttribute('role', 'button')
      wrapper.setAttribute('aria-pressed', 'false')
      const showFallback = () => {
        const fallback = document.createElement('span')
        fallback.className = 'cm-image-fallback'
        fallback.append(editorIcon(ImageOff))
        const message = document.createElement('span')
        if (this.href) {
          const path = document.createElement('bdi')
          path.textContent = this.href
          path.title = this.href
          message.append('"', path, '" not found')
        } else message.textContent = 'Image source missing'
        fallback.append(message)
        wrapper.replaceChildren(fallback)
        wrapper.setAttribute('aria-label', ['Select image', message.textContent, this.alt !== this.href ? this.alt : ''].filter(Boolean).join(' · '))
        measure()
      }
      if (file) {
        const image = document.createElement('img')
        image.className = 'cm-preview-image'
        image.alt = this.alt
        image.draggable = false
        image.onload = measure
        image.onerror = showFallback
        wrapper.append(image)
        wrapper.setAttribute('aria-label', 'Select image ' + (this.alt || file.label))
        const load = file.local ? file.local.load() : view.state.facet(loadImage)[0]?.(file)
        if (load) {
          const signal = beginLoad(wrapper)
          void load.then(blob => {
            if (signal.aborted) return
            const url = URL.createObjectURL(blob)
            signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
            image.src = url
          }).catch(() => {
            if (!signal.aborted) showFallback()
          })
        } else image.src = file.url
      } else showFallback()
      wrapper.onmousedown = (event) => event.stopPropagation()
      const select = (event: Event) => {
        event.stopPropagation()
        event.preventDefault()
        const range = embedAt(view, wrapper)
        if (!range) return
        selectImage(view, range)
        view.focus()
      }
      wrapper.onmouseenter = (event) => {
        if (event.buttons || !view.state.selection.main.empty) return
        const range = embedAt(view, wrapper)
        if (!range) return
        view.dispatch({ effects: [closeHoverTooltips, hoverImage.of(range)] })
      }
      wrapper.onmouseleave = (event) => {
        if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.cm-editorBubbleMenu')) return
        if (view.state.selection.main.empty) view.dispatch({ effects: hoverImage.of(null) })
      }
      wrapper.onclick = select
      wrapper.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') select(event)
      }
      return wrapper
    }

    const kind = file.contentType?.split('/')[0]
    wrapper.className = 'cm-file-embed'
    const tools = document.createElement('span')
    tools.className = 'cm-embed-tools'
    tools.setAttribute('role', 'group')
    tools.setAttribute('aria-label', 'File actions')
    for (const { kind, label, icon } of embedActions) {
      if (kind !== 'copy' && !this.writable) continue
      const button = document.createElement('button')
      button.type = 'button'
      button.className = buttonVariants({ variant: 'ghost', size: 'icon-sm' })
      button.title = label
      button.setAttribute('aria-label', button.title)
      button.append(editorIcon(icon))
      button.onmousedown = (event) => event.preventDefault()
      button.onclick = (event) => {
        event.stopPropagation()
        if (kind === 'copy') return copyFileLink(file)
        if (!canEdit(view.state)) return
        const from = view.posAtDOM(wrapper)
        const to = from + this.source.length
        if (view.state.sliceDoc(from, to) !== this.source) return
        view.dispatch({
          changes: { from, to, insert: '' },
          selection: { anchor: from },
          userEvent: 'delete',
        })
        view.focus()
      }
      tools.append(button)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-file-open'
    button.setAttribute('aria-label', 'Open ' + file.label)
    button.onclick = (event) => {
      event.preventDefault()
      event.stopPropagation()
      openFilePreview(file.id)
    }
    const card = () => {
      button.className = 'cm-file-open cm-file-card'
      button.textContent = file.label
      measure()
    }
    if (kind === 'video' || kind === 'audio') {
      wrapper.classList.add('cm-media-embed')
      const media = document.createElement(kind)
      media.className = 'cm-preview-media'
      media.controls = true
      media.preload = 'metadata'
      media.setAttribute('aria-label', this.alt || file.label)
      media.onloadedmetadata = measure
      media.src = file.url
      button.append(file.label, ' ', editorIcon(ArrowRight, 'inline size-4'))
      button.addEventListener('click', () => media.pause())
      wrapper.append(media, button, tools)
      return wrapper
    }
    card()
    if (file.contentType === 'application/pdf') {
      const canvas = document.createElement('canvas')
      const signal = beginLoad(wrapper)
      button.textContent = 'Loading ' + file.label + '…'
      void import('@/lib/files/pdf')
        .then((pdf) => pdf.firstPage(file.url, canvas, signal))
        .then(() => {
          if (signal.aborted) return
          button.textContent = file.label
          button.prepend(canvas)
          measure()
        })
        .catch(() => {
          if (!signal.aborted) card()
        })
    }
    wrapper.append(button, tools)
    return wrapper
  }

  destroy(wrapper: HTMLElement) {
    loads.get(wrapper)?.abort()
    loads.delete(wrapper)
  }
}

export function copyFileLink(file: EmbedTarget) {
  if (file.local) return void copyToClipboard(file.url, 'Link copied')
  const path = filePath(location.pathname.split('/')[1], file.id)
  void copyToClipboard(new URL(path, location.href).href, 'Link copied')
}

// The widget starts at the inner range. Selection and drag include any wrapping link.
export type RenderedEmbed = TargetRange & { file: EmbedTarget | undefined; outer: TargetRange }
export const renderedEmbeds = Facet.define<(view: EditorView) => ReadonlyMap<number, RenderedEmbed> | undefined>()

function renderedAt(view: EditorView, from: number) {
  return view.state.facet(renderedEmbeds)[0]?.(view)?.get(from)
}

export function embedAt(view: EditorView, wrapper: HTMLElement) {
  return renderedAt(view, view.posAtDOM(wrapper))?.outer
}

export function selectedImage(view: EditorView, { from, to }: TargetRange = view.state.selection.main) {
  if (from === to) return null
  const embed = renderedAt(view, from)
  return embed?.outer.from === from && embed.outer.to === to && isImageEmbed(embed.file)
    ? embed : null
}

export function imageElementAt(view: EditorView, from: number) {
  for (const image of view.contentDOM.querySelectorAll('.cm-image-embed')) {
    if (view.posAtDOM(image) === from) return image
  }
  return null
}

export function selectImage(view: EditorView, { from, to }: TargetRange, scrollTo?: number) {
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: scrollTo === undefined ? view.scrollSnapshot() : EditorView.scrollIntoView(scrollTo),
    userEvent: 'select.image',
  })
}

// Only take over whole image lines. CodeMirror owns wrapped text and mixed inline content.
export function moveAcrossImage(view: EditorView, forward: boolean, axis: 'horizontal' | 'vertical') {
  const { doc, selection } = view.state
  const { main } = selection
  if (selection.ranges.length !== 1) return false
  const current = doc.lineAt(main.head)
  const edge = (line: typeof current) => forward ? line.from : line.to - Number(line.text.endsWith('\r'))
  if (axis === 'horizontal' && main.empty && main.head !== (forward ? current.to : current.from)) return false
  const standalone = (line: typeof current) => {
    if (!line.text.includes('![')) return null
    const from = line.from + line.text.length - line.text.trimStart().length
    const to = line.from + line.text.trimEnd().length
    return from < to && selectedImage(view, { from, to }) ? { from, to } : null
  }
  const here = standalone(current)
  if (!main.empty && (!here || here.from !== main.from || here.to !== main.to)) return false
  const number = current.number + (forward ? 1 : -1)
  if (number < 1 || number > doc.lines) return !!here
  const next = doc.line(number)
  const image = standalone(next)
  if (!here && !image) return false
  if (!here && axis === 'vertical' && doc.lineAt(view.moveVertically(main, forward).head).number !== number) return false

  if (image) {
    selectImage(view, image, forward ? image.from : image.to)
  } else {
    // Leave from the relevant edge even when the image is taller than the viewport.
    if (!forward && next.from < (syntaxTree(view.state).topNode.getChild('Frontmatter')?.to ?? 0)) return true
    view.dispatch({
      selection: EditorSelection.cursor(edge(next)),
      scrollIntoView: true,
      userEvent: 'select',
    })
  }
  return true
}
