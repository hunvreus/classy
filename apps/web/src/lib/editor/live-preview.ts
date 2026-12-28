import { splitWikilink } from '@classy/contracts/link-target'
import { fileTypeForExtension } from '@/lib/workspace/file-types'
import { type PropertyOptions, propertyFiles, previewFilesChanged } from './property-files'
import { inlineMark, type InlineSpan } from './inline-format'
import { visualEmphasis } from './visual-emphasis'
import { CodeLanguage, visualFenceKeys, visualFenceNavigation, visualFences } from './code-fence'
import { deleteInline } from './inline-delete'
import { enclosingMarkdownLink } from './markdown-format'
import { imageAlt } from './image-markdown'
import { liveBlocks, toggleTask } from './live-blocks'
import { cleanFootnotes, footnotes } from './footnotes'
import { visualKeys } from './visual-keys'
import { properties } from './properties'
import { visualElements } from './visual-elements'
import { referenceHref } from './references'
import { liveTables } from './live-tables'
import { syntaxTree } from '@codemirror/language'
import {
  yRemoteSelections,
  yRemoteSelectionsAnnotation,
} from '@/vendor/y-codemirror-next/y-remote-selections'
import { canEdit, isBlockedContext } from './helpers'
import { EditorSelection, Prec, RangeSet, type Range } from '@codemirror/state'
import { BlockWrapper, Decoration, Direction, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'

import { FileEmbed, isImageEmbed, resolveImage, imageElementAt, moveAcrossImage, renderedEmbeds, selectedImage, type RenderedEmbed } from './file-embed'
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
    button.onmousedown = event => event.preventDefault()
    button.onclick = () => {
      const path = view.state.facet(notePath)[0]?.()
      const line = view.state.doc.lineAt(view.posAtDOM(button))
      const heading = documentHeadings(view.state.doc.toString()).find(h => h.line === line.number)
      if (path && heading) copyHeadingLink(path, heading.slug)
    }
    return button
  }
}

const copyHeading = Decoration.widget({ widget: new HeadingLink(), side: -1 })

type Files = () => Target[]
const codeBlocks = new Set(['FencedCode'])
const emphasis = new Set(['Emphasis', 'StrongEmphasis', 'InlineCode', 'Strikethrough'])

class ListMarker extends WidgetType {
  constructor(readonly marker: string) {
    super()
  }
  eq(other: ListMarker) {
    return this.marker === other.marker
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-preview-marker'
    span.textContent = this.marker
    return span
  }
  ignoreEvent() {
    return false
  }
}

class Checkbox extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly editable: boolean,
    readonly label: string,
  ) {
    super()
  }
  eq(other: Checkbox) {
    return other.checked === this.checked && other.editable === this.editable && other.label === this.label
  }
  updateDOM(wrapper: HTMLElement) {
    const input = wrapper.firstElementChild
    if (!(input instanceof HTMLInputElement)) return false
    input.checked = this.checked
    input.disabled = !this.editable
    input.setAttribute('aria-label', this.label || 'Task completed')
    return true
  }
  toDOM(view: EditorView) {
    const input = document.createElement('input')
    input.type = 'checkbox'
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-task-marker'
    wrapper.append(input)
    this.updateDOM(wrapper)
    // Firefox also inserts Space at the editor selection for a nested checkbox.
    input.onkeydown = (event) => {
      if (event.key !== ' ') return
      event.preventDefault()
      if (!event.repeat) input.click()
    }
    input.onchange = () => {
      toggleTask(view, view.posAtDOM(wrapper))
    }
    return wrapper
  }
}

export { previewFilesChanged }
const blockedEmbeds = new Set([
  'InlineMath', 'DisplayMath',
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'CodeText',
  'Frontmatter',
  'HTMLBlock',
  'Table',
  'URL',
])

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
  function resolveEmbed(path: string) {
    return diskImage?.(path) ?? fileAt(path)
  }
  const filesByPosition = new Map<number, RenderedEmbed>()
  function renderEmbed(from: number, to: number, file: Target | undefined, alt: string, source: string, href: string) {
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
    if (isImageEmbed(file)) imageLine(outer.from, outer.to)
    const embed = { file, from, to, outer }
    filesByPosition.set(from, embed)
    if (outer.from !== from) filesByPosition.set(outer.from, embed)
    hideInline(from, to, new FileEmbed(file, alt, source, href, canEdit(state)))
    return outer
  }
  const seen = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    const embeds: { from: number; to: number }[] = []
    for (const match of state.sliceDoc(from, to).matchAll(/!?\[\[([^\[\]\n]+)\]\]/g)) {
      const start = from + match.index
      const end = start + match[0].length
      if (
        isBlockedContext(state, start + 1, blockedEmbeds) ||
        /(?:^|[^\\])(?:\\\\)*\\$/.test(state.sliceDoc(state.doc.lineAt(start).from, start))
      )
        continue
      const source = match[0]
      const embed = source.startsWith('!')
      const { target: path, alias } = splitWikilink(match[1])
      const label = alias ? end - 2 - alias.length : start + (embed ? 3 : 2)
      const target = path.split('#')[0].trim()
      const file = embed ? resolveEmbed(target) : undefined
      const extension = target.match(/\.([^./]+)$/)?.[1]
      const image = embed && extension && fileTypeForExtension(extension.toLowerCase())?.kind === 'image'
      if (embed || !alias) embeds.push({ from: start, to: end })
      else embeds.push({ from: start, to: label })
      if (file || image) {
        const range = renderEmbed(start, end, file, alias?.trim() || file?.label || target, source, target)
        if (range.from < start) showLabel(range.from, range.to, start, end, 'cm-preview-link')
      } else {
        showLabel(start, end, label, end - 2, embed ? 'cm-wikilink-target cm-embed-label' : 'cm-wikilink-target')
      }
    }
    tree.iterate({
      from,
      to,
      enter(node) {
        if (embeds.some((embed) => node.from >= embed.from && node.to <= embed.to)) return false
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
          const end = line.to - Number(line.text.endsWith('\r'))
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
        if (node.name === 'HeaderMark') {
          const space = parent.name.startsWith('ATXHeading') && state.sliceDoc(node.to, node.to + 1) === ' '
          hideMarker(node.from, node.to + Number(space))
        } else if (node.name === 'QuoteMark') {
          const line = state.doc.lineAt(node.from)
          if (!state.sliceDoc(line.from, node.from).includes('>')) {
            ranges.push(Decoration.line({ class: 'cm-preview-quote' }).range(line.from))
          }
          const end = node.to + Number(state.sliceDoc(node.to, node.to + 1) === ' ')
          hideMarker(node.from, end)
        } else if (node.name === 'ListMark') {
          const line = state.doc.lineAt(node.from)
          const after = state.sliceDoc(node.to, line.to)
          const end = node.to + (after.match(/^[ \t]+/)?.[0].length ?? 0)
          const before = state.sliceDoc(line.from, node.from)
          const offset = before.lastIndexOf('>') + 1
          const start = offset ? line.from + offset + Number(before[offset] === ' ') : line.from
          if (start > node.from || !/^\s*$/.test(state.sliceDoc(start, node.from))) return
          const task = parent.getChild('Task')?.getChild('TaskMarker')
          const mark = state.sliceDoc(node.from, node.to)
          const ordered = /^\d/.test(mark)
          const width = task ? 1.5 : ordered ? Math.max(1.75, mark.length * 0.65 + 0.5) : 1.5
          const indent = state.sliceDoc(start, node.from).replace(/\t/g, '    ').length * 0.5
          ranges.push(
            Decoration.line({
              attributes: {
                class: 'cm-preview-list',
                style: `--marker-width:${width}em;--list-offset:${indent}em`,
              },
            }).range(line.from),
          )
          const widget = task ? undefined : new ListMarker(ordered ? mark : '•')
          hideMarker(start, end, widget)
        } else if (node.name === 'TaskMarker') {
          const label = state.sliceDoc(node.to, state.doc.lineAt(node.to).to).trim()
          const widget = new Checkbox(
            state.sliceDoc(node.from + 1, node.from + 2) !== ' ',
            canEdit(state),
            label,
          )
          hideMarker(node.from, node.to + Number(state.sliceDoc(node.to, node.to + 1) === ' '), widget)
        } else if (node.name === 'Link') {
          const link = inlineMark(state, node.node)
          if (!link || link.from !== node.from || state.doc.lineAt(link.from).number !== state.doc.lineAt(link.to).number) return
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
  return { filesByPosition, blocks: RangeSet.of(blocks, true), decorations, spans, atomic: decorations.update({ filter: (_, __, value) => value.spec.atomic }) }
}

// Atomic ranges skip the contents of a marker but still stop on both edges.
// Step over adjacent hidden delimiters before moving one visible grapheme.
function moveInline(view: EditorView, spans: InlineSpan[], right: boolean, extend: boolean) {
  const { main, ranges } = view.state.selection
  if (ranges.length !== 1) return false
  const forward = right === (view.textDirectionAt(main.head) === Direction.LTR)
  if (!extend && moveAcrossImage(view, forward, 'horizontal')) return true
  if (!spans.length) return false
  function skip(pos: number, exitingOnly: boolean) {
    for (;;) {
      const span = spans.find(s => forward
        ? s.end === pos || (!exitingOnly && s.from === pos)
        : s.start === pos || (!exitingOnly && s.to === pos))
      if (!span) return pos
      const next = forward
        ? pos === span.end ? span.to : span.start
        : pos === span.start ? span.from : span.end
      if (next === pos) return pos
      pos = next
    }
  }
  if (!main.empty && !extend) {
    const edge = forward ? main.to : main.from
    const head = skip(edge, true)
    if (head === edge) return false
    view.dispatch({ selection: EditorSelection.cursor(head), scrollIntoView: true, userEvent: 'select' })
    return true
  }
  const start = skip(main.head, false)
  const moved = view.moveByChar(start === main.head ? main : EditorSelection.cursor(start), forward)
  const head = extend ? moved.head : skip(moved.head, true)
  if (start === main.head && head === moved.head) return false
  const anchor = main.empty ? start : main.anchor
  view.dispatch({
    selection: extend ? EditorSelection.range(anchor, head) : EditorSelection.cursor(head),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}

export function livePreview(files: Files = () => [], folder = '', { upload, targets = files, previews }: PropertyOptions = {}) {
  // One index per workspace snapshot, shared by all embeds and properties.
  function indexFiles() {
    const embed = workspaceFiles(files(), folder)
    return { embed, property: files === targets ? embed : workspaceFiles(targets(), folder) }
  }
  let lookup = indexFiles()
  return [
    EditorView.contentAttributes.of({ class: 'cm-live-preview' }),
    visualFences.of(true),
    visualFenceNavigation,
    visualFenceKeys,
    Prec.highest(keymap.of([
      { key: 'ArrowDown', run: view => moveAcrossImage(view, true, 'vertical') },
      { key: 'ArrowUp', run: view => moveAcrossImage(view, false, 'vertical') },
    ])),
    EditorView.decorations.compute(['selection', 'doc'], (state) => {
      const line = state.doc.lineAt(state.selection.main.head)
      if (!isBlockedContext(state, line.from, codeBlocks)) return Decoration.none
      return Decoration.set([Decoration.line({ class: 'cm-preview-current' }).range(line.from)])
    }),
    // CodeMirror replacement widgets do not inherit marks covering the replaced text.
    EditorView.updateListener.of(({ view, selectionSet, viewportChanged, docChanged }) => {
      if (!selectionSet && !viewportChanged && !docChanged) return
      const range = view.state.selection.main
      for (const rule of view.contentDOM.querySelectorAll('.cm-divider')) {
        const from = view.posAtDOM(rule)
        rule.classList.toggle('cm-selected-rule', view.state.selection.ranges.length === 1 && range.from === from && range.to === from + Number(rule.getAttribute('data-length')))
      }
      const selected = selectedImage(view)
      const active = selected && imageElementAt(view, selected.from)
      const previous = view.contentDOM.querySelector('.cm-image-embed[aria-pressed=true]')
      if (previous === active) return
      previous?.setAttribute('aria-pressed', 'false')
      active?.setAttribute('aria-pressed', 'true')
    }),
    propertyFiles.of({
      previews, upload,
      list: () => targets().filter(file => file.kind === 'file'),
      resolve: path => lookup.property(encodeURIComponent(path)),
    }),
    properties,
    footnotes,
    cleanFootnotes,
    visualElements,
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
          const filesChanged = update.transactions.some(tx => tx.effects.some(effect => effect.is(previewFilesChanged)))
          if (filesChanged) lookup = indexFiles()
          if (
            filesChanged ||
            update.transactions.some(tx => tx.annotation(yRemoteSelectionsAnnotation)) ||
            update.docChanged ||
            update.viewportChanged ||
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
          EditorView.blockWrappers.of((view) => view.plugin(plugin)?.rendered.blocks ?? RangeSet.empty),
          renderedEmbeds.of(view => view.plugin(plugin)?.rendered.filesByPosition),
          EditorView.atomicRanges.of((view) => view.plugin(plugin)?.rendered.atomic ?? Decoration.none),
          Prec.highest(
            keymap.of(
              ['ArrowLeft', 'ArrowRight'].map(key => ({
                key,
                run: (view: EditorView) => moveInline(view, view.plugin(plugin)?.rendered.spans ?? [], key === 'ArrowRight', false),
                shift: (view: EditorView) => moveInline(view, view.plugin(plugin)?.rendered.spans ?? [], key === 'ArrowRight', true),
              })),
            ),
          ),
          Prec.highest(
            keymap.of(
              ['Backspace', 'Delete'].map((key) => ({
                key,
                run: (view: EditorView) => {
                  if (view.state.selection.ranges.length === 1 && canEdit(view.state) && selectedImage(view)) {
                    const { from, to } = view.state.selection.main
                    view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete' })
                    return true
                  }
                  return deleteInline(view, view.plugin(plugin)?.rendered.spans ?? [], key === 'Delete')
                },
              })),
            ),
          ),
        ],
      },
    ),
  ]
}
