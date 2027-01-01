import type { LinkOptions } from './link-input'
import { shortcuts } from '@/lib/editor/shortcuts'
import { canEdit } from '@/lib/editor/helpers'
import { centeredRange } from '@/lib/editor/range-rect'
import { Facet, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  type EditorView,
  keymap,
  showTooltip,
  type Tooltip,
  type TooltipView,
  type ViewUpdate,
} from '@codemirror/view'
import { createRoot, type Root } from 'react-dom/client'

import { hoverImage, imageElementAt, selectImage, selectedImage } from '@/lib/editor/file-embed'
import { lazyTool } from './lazy-tool'

const EditorBubbleMenuView = lazyTool(
  () => import('./bubble-menu-view').then(m => m.EditorBubbleMenuView),
  'Couldn’t load the toolbar. Reload after your changes sync.',
)

type BubbleState = {
  target: number
  hovering?: boolean
  image?: boolean
  linkRequest?: number
  dismissed: boolean
  from: number
  to: number
}

type BubbleOptions = {
  links?: LinkOptions
  commentEnabled: boolean
  formattingEnabled: boolean
  onComment?: (view: EditorView) => boolean
}

const bubbleOptionsFacet = Facet.define<BubbleOptions, BubbleOptions>({
  combine(values) {
    return values.at(-1) ?? { commentEnabled: false, formattingEnabled: true }
  },
})

const editLink = StateEffect.define<null>()
const dismissBubble = StateEffect.define<null>()

function dismissEditorBubbleMenu(view: EditorView) {
  view.dispatch({ effects: dismissBubble.of(null) })
}

const bubbleField = StateField.define<BubbleState | null>({
  create() {
    return null
  },
  update(value, transaction) {
    const selection = transaction.state.selection.main
    const options = transaction.state.facet(bubbleOptionsFacet)

    if (selection.empty) {
      const hover = transaction.effects.find(effect => effect.is(hoverImage))
      if (hover) return hover.value ? { ...hover.value, target: (value?.target ?? 0) + 1, hovering: true, image: true, dismissed: false } : null
      if (transaction.selection || transaction.docChanged || transaction.effects.some(e => e.is(dismissBubble))) return null
      return value?.hovering ? value : null
    }

    if (transaction.isUserEvent('select.block') || transaction.isUserEvent('select.table')) return null
    // A peer typing above the selection moves its coordinates, not its identity.
    const mapped = value && !transaction.selection && transaction.docChanged &&
      !transaction.changes.touchesRange(value.from, value.to)
    const sameSelection = value && !transaction.isUserEvent('select.image') &&
      (mapped || (value.from === selection.from && value.to === selection.to))

    const requestLink = transaction.effects.some(effect => effect.is(editLink))
    const linkRequest = requestLink ? (value?.linkRequest ?? 0) + 1 : sameSelection ? value.linkRequest : undefined
    const prefix = transaction.state.sliceDoc(selection.from, selection.from + 2)
    const possibleImage = prefix === '![' || prefix === '[!'
    if (
      transaction.state.selection.ranges.length > 1 ||
      (!linkRequest && !possibleImage &&
        !options.commentEnabled &&
        (!options.formattingEnabled || !canEdit(transaction.state)))
    ) {
      return null
    }

    const dismissed = transaction.effects.some((effect) => effect.is(dismissBubble))
    if (!requestLink && sameSelection && (!dismissed || value.dismissed)) {
      return value.from === selection.from && value.to === selection.to
        ? value : { ...value, from: selection.from, to: selection.to }
    }
    return {
      target: sameSelection ? value.target : (value?.target ?? 0) + 1,
      image: transaction.isUserEvent('select.image') ||
        (value?.image && (sameSelection || (possibleImage && transaction.isUserEvent('input.format')))),
      linkRequest,
      dismissed,
      from: selection.from,
      to: selection.to,
    }
  },
  provide: (field) =>
    showTooltip.from(field, (value) => (value && !value.dismissed ? createBubbleTooltip(value) : null)),
})

export function editorBubbleMenuExtension(options: BubbleOptions): Extension {
  return [
    bubbleField,
    keymap.of([
      {
        key: 'Escape',
        run(view) {
          const bubble = view.state.field(bubbleField, false)
          if (!bubble || bubble.dismissed) {
            return false
          }

          dismissEditorBubbleMenu(view)
          return true
        },
      },
      {
        key: shortcuts.link.key,
        run(view) {
          const { selection } = view.state
          if (!canEdit(view.state) || selection.main.empty || selection.ranges.length !== 1) return false
          view.dispatch({ effects: editLink.of(null) })
          return true
        },
      },
      {
        key: shortcuts.comment.key,
        run: runCommentAction,
      },
    ]),
    bubbleOptionsFacet.of(options),
  ]
}

function createBubbleTooltip(value: BubbleState): Tooltip {
  return {
    above: !value.image,
    arrow: false,
    clip: true,
    create: value.image ? createImageBubbleView : createBubbleView,
    end: value.to,
    pos: value.from,
    strictSide: !!value.image,
  }
}

// Separate factories keep CodeMirror from reusing the text tooltip's flipped side.
function createImageBubbleView(view: EditorView): TooltipView {
  return new BubbleTooltip(view)
}

function createBubbleView(view: EditorView): TooltipView {
  return new BubbleTooltip(view)
}

class BubbleTooltip implements TooltipView {
  dom: HTMLElement
  offset = { x: 0, y: 8 }
  overlap = true
  private root: Root
  private version = 0
  private imageFrom?: number
  private inputAbove = false

  constructor(private view: EditorView) {
    this.dom = document.createElement('div')
    this.dom.className = 'cm-editorBubbleMenu'
    this.dom.onmouseleave = (event) => {
      if (!view.state.field(bubbleField)?.hovering) return
      if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.cm-image-embed')) return
      view.dispatch({ effects: hoverImage.of(null) })
    }
    // Hover never moves the caret. Select the image before an action uses the selection.
    this.dom.addEventListener('pointerdown', () => {
      const bubble = view.state.field(bubbleField)
      if (bubble?.hovering) {
        selectImage(view, bubble)
      }
    }, true)
    this.root = createRoot(this.dom)
    this.render()
  }

  getCoords() {
    if (this.imageFrom !== undefined) {
      const image = imageElementAt(this.view, this.imageFrom)
      if (image) {
        const rect = image.getBoundingClientRect()
        const menu = this.dom.getBoundingClientRect()
        const viewport = this.view.scrollDOM.getBoundingClientRect()
        const inset = 6
        // Pin just below the header, but never let the toolbar leave its image.
        const stickyTop = viewport.top + 8
        const top = Math.max(rect.top + inset, Math.min(stickyTop, rect.bottom - menu.height - inset))
        const inputHeight = this.dom.querySelector('input')?.parentElement?.offsetHeight ?? 0
        const below = viewport.bottom - top - menu.height
        this.inputAbove = below < inputHeight + inset && top - viewport.top > below
        const right = rect.right - inset
        this.offset = { x: -menu.width, y: 0 }
        return { top, bottom: top, left: right, right }
      }
    }
    const { offset, coords } = centeredRange(this.view, this.view.state.selection.main, this.dom)
    this.offset = offset
    return coords
  }

  positioned() {
    if (this.imageFrom === undefined) return
    const edge = 'calc(100% + 4px)'
    this.dom.style.setProperty('--image-input-position', this.inputAbove ? `auto ${edge}` : `${edge} auto`)
  }

  update(update: ViewUpdate) {
    if (
      update.startState.field(bubbleField, false) !== update.state.field(bubbleField, false) ||
      update.docChanged ||
      update.selectionSet ||
      canEdit(update.startState) !== canEdit(update.state) ||
      update.startState.facet(bubbleOptionsFacet) !== update.state.facet(bubbleOptionsFacet)
    ) {
      this.version += 1
      this.render()
    }
  }

  destroy() {
    this.root.unmount()
  }

  private render() {
    const options = this.view.state.facet(bubbleOptionsFacet)

    const bubble = this.view.state.field(bubbleField)
    const linkRequest = bubble?.linkRequest
    const image = selectedImage(this.view, bubble ?? undefined)
    this.imageFrom = image?.from
    const formattingEnabled = canEdit(this.view.state) && (options.formattingEnabled || !!image || !!linkRequest)
    this.dom.hidden = !image?.file && !options.commentEnabled && !formattingEnabled
    if (this.dom.hidden) {
      this.root.render(null)
      return
    }
    this.root.render(
      <EditorBubbleMenuView
        target={bubble?.target ?? 0}
        range={bubble ?? this.view.state.selection.main}
        image={image}
        links={options.links}
        linkRequest={linkRequest}
        formattingEnabled={formattingEnabled}
        commentEnabled={options.commentEnabled}
        onComment={options.onComment ? runCommentAction : undefined}
        view={this.view}
        version={this.version}
      />,
    )
  }
}

function runCommentAction(view: EditorView) {
  const options = view.state.facet(bubbleOptionsFacet)
  // The preference controls the button. Permission controls the shortcut.
  if (!options.onComment || view.state.selection.ranges.length !== 1 || view.state.selection.main.empty) {
    return false
  }

  const handled = options.onComment(view)
  if (handled) {
    dismissEditorBubbleMenu(view)
  }
  return handled
}
