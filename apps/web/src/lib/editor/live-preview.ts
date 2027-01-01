import { lineEnd } from './line-endings'
import { splitWikilink } from '@classy/contracts/link-target'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { type PropertyOptions, propertyFiles, previewFilesChanged } from './property-files'
import { inlineMark, type InlineSpan } from './inline-format'
import { visualEmphasis } from './visual-emphasis'
import { CodeLanguage, visualFenceKeys, visualFenceNavigation } from './code-fence'
import { enclosingMarkdownLink } from './markdown-format'
import { imageAlt } from './image-markdown'
import { blockMarker, liveBlocks } from './live-blocks'
import { blockBoundaryInput, imageKeys, inlineKeys, visualKeys } from './visual-keys'
import { properties } from './properties'
import { citationGroups, visualElements } from './visual-elements'
import { referenceHref, wikilinksIn } from './references'
import { liveTables } from './live-tables'
import { syntaxTree } from '@codemirror/language'
import { yRemoteSelections, yRemoteSelectionsAnnotation } from '@/vendor/y-codemirror-next/y-remote-selections'
import { canEdit, isBlockedContext, visualMode } from './helpers'
import { Prec, RangeSet, type Range } from '@codemirror/state'
import { BlockWrapper, Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'

import {
  FileEmbed,
  FileLabel,
  isImageEmbed,
  imageEdge,
  resolveImage,
  imageElementAt,
  renderedEmbeds,
  selectedImage,
  type RenderedEmbed,
} from './file-embed'
import { workspaceFiles, type EmbedTarget as Target } from './link-format'
import { Hash } from '@/components/icons'
import { copyHeadingLink } from '@/features/workspace/notes/export'
import { documentHeadings } from './headings'
import { editorIcon } from './icon'
import { notePath } from './inline-actions'

class HeadingLink extends WidgetType {
  toDOM(view: EditorView) {
    const button = document.createElement('button')
    button.type = 'button'
    button.title = 'Copy link to heading'
    button.setAttribute('aria-label', button.title)
    button.className = 'cm-copyHeading copy-heading-link'
    button.append(editorIcon(Hash, 'size-4'))
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => {
      const path = view.state.facet(notePath)[0]?.()
      const line = view.state.doc.lineAt(view.posAtDOM(button))
      const heading = documentHeadings(view.state.doc.toString()).find((h) => h.line === line.number)
      if (path && heading) copyHeadingLink(path, heading.slug)
    }
    return button
  }
}

const copyHeading = Decoration.widget({ widget: new HeadingLink(), side: -1 })

type Files = () => Target[]
const codeBlocks = new Set(['FencedCode'])
const emphasis = new Set(['Emphasis', 'StrongEmphasis', 'InlineCode', 'Strikethrough'])

const codeBlock = BlockWrapper.create({ tagName: 'div', attributes: { class: 'cm-code-block' } })

function render(view: EditorView, fileAt: ReturnType<typeof workspaceFiles>) {
  const { state } = view
  const ranges: Range<Decoration>[] = []
  const blocks: Range<BlockWrapper>[] = []
  const spans: InlineSpan[] = []
  const tree = syntaxTree(state)
  const remote = view.plugin(yRemoteSelections)?.decorations
  // A peer in Source can place a caret inside a hidden marker. Show their
  // existing caret at the visible text boundary without changing their selection.
  function hideMarker(from: number, to: number, widget?: WidgetType, inline = false) {
    if (to <= from) return
    ranges.push(Decoration.replace({ widget, atomic: inline }).range(from, to))
    remote?.between(from, to, (a, b, decoration) => {
      if (a === b && a > from && a < to && decoration.spec.widget) ranges.push(decoration.range(to))
    })
  }
  function hideInline(from: number, to: number, widget?: WidgetType) {
    hideMarker(from, to, widget, true)
  }
  function showLabel(from: number, to: number, start: number, end: number, cls: string) {
    spans.push({ kind: 'link', from, start, end, to })
    hideInline(from, start)
    ranges.push(Decoration.mark({ class: cls }).range(start, end))
    hideInline(end, to)
  }
  function imageLine(from: number, to: number) {
    const line = state.doc.lineAt(from)
    if (line.text.trim() === state.sliceDoc(from, to)) {
      ranges.push(Decoration.line({ class: 'cm-image-line' }).range(line.from))
    }
  }
  const diskImage = state.facet(resolveImage)[0]
  const showFiles = state.facet(propertyFiles)?.previews?.files !== false
  function resolveEmbed(path: string) {
    return diskImage?.(path) ?? fileAt(path)
  }
  const filesByPosition = new Map<number, RenderedEmbed>()
  function renderEmbed(
    from: number,
    to: number,
    file: Target | undefined,
    alt: string,
    source: string,
    href: string,
  ) {
    let outer = { from, to }
    // Only single-line embeds reach this point. Keep parsing local to the rendered line.
    if (from && state.sliceDoc(from - 1, from) === '[' && state.sliceDoc(to, to + 2) === '](') {
      const line = state.doc.lineAt(from)
      const start = from - 1 - line.from
      const link = enclosingMarkdownLink(line.text, start, to - line.from)
      if (link?.from === start && link.label.length === to - from) {
        outer = { from: from - 1, to: line.from + link.to }
      }
    }
    if (file && !showFiles && !file.local) {
      hideInline(from, to, new FileLabel(file, alt))
      return outer
    }
    if (isImageEmbed(file)) imageLine(outer.from, outer.to)
    const embed = { file, from, to, outer }
    filesByPosition.set(from, embed)
    if (outer.from !== from) filesByPosition.set(outer.from, embed)
    hideInline(from, to, new FileEmbed(file, alt, source, href, canEdit(state)))
    return outer
  }
  const seen = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    const wiki: { from: number; to: number }[] = []
    for (const { start, end, source, embed, label: raw } of wikilinksIn(state, from, to, true)) {
      const { target: path, alias } = splitWikilink(raw)
      const label = alias ? end - 2 - alias.length : start + (embed ? 3 : 2)
      const target = path.split('#')[0].trim()
      const file = embed ? resolveEmbed(target) : undefined
      const extension = target.match(/\.([^./]+)$/)?.[1]
      const image = embed && extension && fileTypeForExtension(extension.toLowerCase())?.kind === 'image'
      wiki.push({ from: start, to: embed || !alias ? end : label })
      if (file || image) {
        const range = renderEmbed(start, end, file, alias?.trim() || file?.label || target, source, target)
        if (range.from < start) showLabel(range.from, range.to, start, end, 'cm-preview-link')
      } else {
        showLabel(start, end, label, end - 2, embed ? 'cm-wikilink-target cm-embed-label' : 'cm-wikilink-target')
      }
    }
    // Nodes and wiki ranges both arrive in source order. Walk past hidden
    // targets once, leaving alias text available for nested formatting.
    let next = 0
    tree.iterate({
      from,
      to,
      enter(node) {
        while (next < wiki.length && wiki[next].to <= node.from) next++
        const hidden = wiki[next]
        if (hidden && node.from >= hidden.from && node.to <= hidden.to) return false
        if (['CodeBlock', 'HTMLBlock', 'Frontmatter', 'CodeText'].includes(node.name)) return false
        const parent = node.node.parent
        if (!parent || seen.has(node.from)) return
        if (/^(ATX|Setext)Heading[1-6]$/.test(node.name)) {
          const line = state.doc.lineAt(node.from)
          ranges.push(
            Decoration.line({ class: 'cm-preview-heading cm-preview-h' + node.name.at(-1) }).range(line.from),
          )
          if (parent.name === 'Document' && state.facet(notePath).length) ranges.push(copyHeading.range(line.from))
          return
        }
        if (node.name === 'FencedCode') {
          const line = state.doc.lineAt(node.from)
          const end = lineEnd(line)
          seen.add(node.from)
          blocks.push(codeBlock.range(line.from, node.to))
          const source = state.sliceDoc(node.from, end)
          ranges.push(Decoration.line({ class: 'cm-code-start' }).range(line.from))
          hideInline(node.from, end, new CodeLanguage(source, canEdit(view.state)))
          const close = node.node.lastChild
          if (close?.name === 'CodeMark' && close.from !== node.from) {
            ranges.push(Decoration.line({ class: 'cm-code-end' }).range(state.doc.lineAt(close.from).from))
            hideInline(close.from, close.to)
          }
          return false
        }
        const marker = blockMarker(state, node)
        if (marker) {
          if (marker.line) ranges.push(marker.line)
          hideMarker(marker.from, marker.to, marker.widget)
        } else if (node.name === 'Link') {
          const link = inlineMark(state, node.node)
          if (
            !link ||
            link.from !== node.from ||
            state.doc.lineAt(link.from).number !== state.doc.lineAt(link.to).number
          )
            return
          showLabel(link.from, link.to, link.start, link.end, 'cm-preview-link')
        } else if (node.name === 'Image') {
          const url = node.node.getChild('URL')
          if (state.doc.lineAt(node.from).number !== state.doc.lineAt(node.to).number) return false
          const href = url ? state.sliceDoc(url.from, url.to) : referenceHref(state, node.node)
          const source = state.sliceDoc(node.from, node.to)
          if (!href && !source.endsWith(']()')) return false
          const file = href ? resolveEmbed(href) : undefined
          const label = node.node.getChild('LinkLabel')
          const alt = imageAlt(source) || (label ? state.sliceDoc(label.from + 1, label.to - 1) : '')
          renderEmbed(node.from, node.to, file, alt, source, href?.replace(/^<|>$/g, '') ?? '')
          return false
        } else if (emphasis.has(node.name)) {
          const span = inlineMark(state, node.node)
          if (!span) return
          spans.push(span)
          hideInline(span.from, span.start)
          hideInline(span.end, span.to)
        } else if (node.name === 'Escape' && parent.name !== 'TableCell') {
          hideInline(node.from, node.from + 1)
        } else return
        seen.add(node.from)
      },
    })
  }
  const decorations = Decoration.set(ranges, true)
  const atomic = decorations.update({ filter: (_, __, value) => value.spec.atomic })
  return {
    filesByPosition,
    blocks: RangeSet.of(blocks, true),
    decorations,
    spans,
    atomic,
    ...citationGroups(view, atomic, spans),
  }
}

export function livePreview(
  files: Files = () => [],
  folder = '',
  { upload, targets = files, previews }: PropertyOptions = {},
) {
  // One index per workspace snapshot, shared by all embeds and properties.
  function indexFiles() {
    const embed = workspaceFiles(files(), folder)
    return { embed, property: files === targets ? embed : workspaceFiles(targets(), folder) }
  }
  let lookup = indexFiles()
  return [
    EditorView.contentAttributes.of({ class: 'cm-live-preview' }),
    visualMode.of(true),
    visualFenceNavigation,
    visualFenceKeys,
    imageEdge,
    imageKeys,
    EditorView.decorations.compute(['selection', 'doc'], (state) => {
      const line = state.doc.lineAt(state.selection.main.head)
      if (!isBlockedContext(state, line.from, codeBlocks)) return Decoration.none
      return Decoration.set([Decoration.line({ class: 'cm-preview-current' }).range(line.from)])
    }),
    // CodeMirror replacement widgets do not inherit marks covering the replaced text.
    EditorView.updateListener.of(({ view, startState, selectionSet, viewportChanged, docChanged }) => {
      if (!selectionSet && !viewportChanged && !docChanged) return
      const range = view.state.selection.main
      if (!range.empty || !startState.selection.main.empty) {
        for (const block of view.contentDOM.querySelectorAll('.cm-divider, .cm-rendered-DisplayMath')) {
          const from = view.posAtDOM(block)
          block.classList.toggle(
            'cm-selected-block',
            view.state.selection.ranges.length === 1 &&
              range.from === from &&
              range.to === from + Number(block.getAttribute('data-length')),
          )
        }
      }
      const selected = selectedImage(view)
      const active = selected && imageElementAt(view, selected.from)
      const previous = view.contentDOM.querySelector('.cm-image-embed[aria-pressed=true]')
      if (previous === active) return
      previous?.setAttribute('aria-pressed', 'false')
      active?.setAttribute('aria-pressed', 'true')
    }),
    propertyFiles.of({
      previews,
      upload,
      list: () => targets().filter((file) => file.kind === 'file'),
      resolve: (path) => lookup.property(encodeURIComponent(path)),
    }),
    properties,
    visualElements,
    blockBoundaryInput,
    liveTables,
    visualKeys,
    visualEmphasis,
    liveBlocks,
    ViewPlugin.fromClass(
      class {
        rendered
        constructor(view: EditorView) {
          this.rendered = render(view, lookup.embed)
        }
        update(update: ViewUpdate) {
          const filesChanged = update.transactions.some((tx) =>
            tx.effects.some((effect) => effect.is(previewFilesChanged)),
          )
          if (filesChanged) lookup = indexFiles()
          if (
            filesChanged ||
            update.startState.facet(resolveImage) !== update.state.facet(resolveImage) ||
            update.transactions.some((tx) => tx.annotation(yRemoteSelectionsAnnotation)) ||
            update.docChanged ||
            update.viewportChanged ||
            update.startState.field(visualElements, false) !== update.state.field(visualElements) ||
            canEdit(update.startState) !== canEdit(update.state) ||
            syntaxTree(update.startState) !== syntaxTree(update.state)
          ) {
            this.rendered = render(update.view, lookup.embed)
          }
        }
      },
      {
        decorations: (plugin) => plugin.rendered.decorations,
        provide: (plugin) => [
          // Keep soft breaks inside existing marks so inline code keeps one padded background.
          Prec.highest(EditorView.decorations.of((view) => view.plugin(plugin)?.rendered.breaks ?? Decoration.none)),
          EditorView.outerDecorations.of((view) => view.plugin(plugin)?.rendered.citations ?? Decoration.none),
          EditorView.blockWrappers.of((view) => view.plugin(plugin)?.rendered.blocks ?? RangeSet.empty),
          renderedEmbeds.of((view) => view.plugin(plugin)?.rendered.filesByPosition),
          EditorView.atomicRanges.of((view) => view.plugin(plugin)?.rendered.atomic ?? Decoration.none),
          inlineKeys((view) => view.plugin(plugin)?.rendered.spans ?? []),
        ],
      },
    ),
  ]
}
