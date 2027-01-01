import { GFM, InlineContext, Table, type MarkdownConfig } from '@lezer/markdown'
import { ParseContext, syntaxTree } from '@codemirror/language'
import type { Range } from '@codemirror/state'
import { Decoration, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { Tag, styleTags, tags } from '@lezer/highlight'
import { isEscaped, occupiesWholeLines, visualMode } from './helpers'

export const listMarkTag = Tag.define(tags.processingInstruction)
export const linkMarkTag = Tag.define(tags.processingInstruction)
export const linkUrlTag = Tag.define(tags.url)
export const linkTextTag = Tag.define(tags.content)
export const codeBlockTextTag = Tag.define(tags.content)

// Match the GFM rule without trailing spaces or the CR retained for Yjs.
// Keep the original lines and offsets in the shared document.
const noteTables: MarkdownConfig = {
  ...Table,
  parseBlock: Table.parseBlock?.map(parser => ({
    ...parser,
    leaf(cx, leaf) {
      const table = parser.leaf?.(cx, leaf)
      if (!table) return null
      const next = table.nextLine.bind(table)
      table.nextLine = (context, line, block) => {
        // Once a rule has been read, a divider ends a valid grid. Otherwise
        // let Lezer decide whether it underlines a Setext heading.
        table.nextLine = (cx, row, source) => {
          if (row.text[row.pos] === '-' && /^-{3,}\s*$/.test(row.text.slice(row.pos)) && table.finish(cx, source)) return true
          return next(cx, row, source)
        }
        const text = line.text
        const header = block.content
        const pos = line.pos
        if (!pos && !/\s$/.test(text) && !header.endsWith('\r')) return next(context, line, block)
        // Lezer slices at line.pos and then counts cells starting at that
        // offset again. Present one logical rule with the same source start.
        const start = context.lineStart
        context.lineStart += pos
        line.pos = 0
        line.text = text.slice(pos).trimEnd()
        block.content = header.replace(/\r$/, '')
        try {
          return next(context, line, block)
        } finally {
          block.content = header
          context.lineStart = start
          line.pos = pos
          line.text = text
        }
      }
      return table
    },
  })),
}

export const mathSourceLimit = 8192
export const mathBlockLimit = mathSourceLimit + 4
export const mathFence = /^ {0,3}\$\$[ \t]*\r?$/
const math: MarkdownConfig = {
  defineNodes: ['InlineMath', { name: 'DisplayMath', block: true }],
  parseBlock: [{
    name: 'DisplayMath',
    after: 'FencedCode',
    endLeaf(_, line, leaf) {
      if (line.next !== 36 || !mathFence.test(line.text)) return false
      // The previous paragraph may already have opened with "$$x".
      return !leaf.content.startsWith('$$') || leaf.content.includes('$$', 2)
    },
    parse(cx, line) {
      if (line.next !== 36 || !mathFence.test(line.text) || cx.parentType().name !== 'Document') return false
      // nextLine() cannot rewind. Only consume the block after finding its
      // closing fence, so an unfinished equation never hides the rest of the note.
      const doc = ParseContext.get()?.state.doc
      if (!doc) return false
      const from = cx.lineStart + line.pos
      const limit = from + mathBlockLimit
      for (let n = doc.lineAt(from).number + 1; n <= doc.lines; n++) {
        const next = doc.line(n)
        if (next.from >= limit || /^ {0,3}(?:`{3}|~{3})/.test(next.text)) break
        if (!mathFence.test(next.text)) continue
        const to = next.from + next.text.trimEnd().length
        if (to >= limit) break
        while (cx.lineStart < to && cx.nextLine()) {}
        cx.addElement(cx.elt('DisplayMath', from, to))
        return true
      }
      return false
    },
  }],
  parseInline: [{
    name: 'Math',
    parse(cx, char, pos) {
      if (char !== 36 || cx.char(pos - 1) === 36) return -1
      const display = cx.char(pos + 1) === 36
      const start = pos + (display ? 2 : 1)
      if (!display && /\s/.test(cx.slice(start, start + 1))) return -1
      for (let i = start; i < cx.end && i - start < mathSourceLimit; i++) {
        const next = cx.char(i)
        if (next === 92) { i++; continue }
        if (!display && next === 10) break
        if (next !== 36 || (display && cx.char(i + 1) !== 36)) continue
        if (i === start || (!display && (/\s/.test(cx.slice(i - 1, i)) || /[0-9$]/.test(cx.slice(i + 1, i + 2))))) break
        return cx.addElement(cx.elt(display ? 'DisplayMath' : 'InlineMath', pos, i + (display ? 2 : 1)))
      }
      return -1
    },
  }],
}

// A one-word definition otherwise becomes a link reference with a URL for its body.
const definitionMark = /^( {0,3})(\[\^[^\[\]\s]+\]:)/

function footnoteAt(cx: InlineContext, pos: number) {
  if (cx.char(pos) !== 91 || cx.char(pos + 1) !== 94) return
  return /^\[\^[^\[\]\s]+\](?!\()/.exec(cx.slice(pos, Math.min(cx.end, pos + 1000)))?.[0]
}

const notes: MarkdownConfig = {
  defineNodes: [{ name: 'FootnoteDefinition', block: true }, 'FootnoteMark', 'FootnoteRef'],
  parseBlock: [{
    name: 'FootnoteDefinition',
    before: 'LinkReference',
    endLeaf: (_, line) => definitionMark.test(line.text),
    parse(cx, line) {
      const mark = definitionMark.exec(line.text)
      if (!mark) return false
      const start = cx.lineStart + mark[1].length
      const children = [cx.elt('FootnoteMark', start, start + mark[2].length)]
      let offset = mark[0].length
      let end: number
      do {
        end = cx.lineStart + line.text.replace(/\r$/, '').length
        children.push(...cx.parser.parseInline(line.text.slice(offset), cx.lineStart + offset))
        offset = 0
      } while (cx.nextLine() && /^(?: {4}|\t)/.test(line.text))
      cx.addElement(cx.elt('FootnoteDefinition', start, end, children))
      return true
    },
  }],
  parseInline: [{
    name: 'CitedWikiEmbed',
    before: 'LinkEnd',
    parse(cx, char, pos) {
      // Let inline code claim its contents first. Close a wiki embed here
      // so Lezer doesn't take the following citation as its image label.
      if (char !== 93 || cx.char(pos - 1) !== 93 || !footnoteAt(cx, pos + 1)) return -1
      const index = cx.findOpeningDelimiter(InlineContext.imageStart)
      if (index == null) return -1
      const open = cx.getDelimiterAt(index)
      if (!open) return -1
      const embed = cx.slice(open.from, pos + 1)
      if (!/^!\[\[[^\[\]\n]+\]\]$/.test(embed) || isEscaped(embed, embed.length - 2)) return -1
      return cx.addElement(cx.elt('Image', open.from, pos + 1, [
        cx.elt('LinkMark', open.from, open.to), ...cx.takeContent(index), cx.elt('LinkMark', pos, pos + 1),
      ]))
    },
  }, {
    name: 'FootnoteRef',
    before: 'Link',
    parse(cx, char, pos) {
      if (char !== 91) return -1
      const mark = footnoteAt(cx, pos)
      return mark ? cx.addElement(cx.elt('FootnoteRef', pos, pos + mark.length)) : -1
    },
  }],
}

export const markdownExtensions = [
  notes,
  math,
  ...GFM.map(extension => extension === Table ? noteTables : extension),
  {
    props: [
      styleTags({
        'ListMark TaskMarker': listMarkTag,
        'Link/... Image/...': linkTextTag,
        'URL Autolink': linkUrlTag,
        LinkMark: linkMarkTag,
        CodeText: codeBlockTextTag,
      }),
    ],
  },
]

export const markdownDecorations = ViewPlugin.define(view => ({
  decorations: decorate(view),
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.startState.facet(visualMode) !== update.state.facet(visualMode)
      || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = decorate(update.view)
    }
  },
}), { decorations: plugin => plugin.decorations })

const footnoteDelimiter = Decoration.mark({ class: 'tok-meta' })
const footnoteLabel = Decoration.mark({ class: 'cm-footnote-label' })

function decorate(view: EditorView) {
  const { doc } = view.state
  const visual = view.state.facet(visualMode)
  const tree = syntaxTree(view.state)
  const ranges: Range<Decoration>[] = []
  const blockLines = new Set<number>()
  let previousLine = 0
  let lastInline = -1

  // Folded or very long lines can split a syntax node across visible ranges.
  for (const { from, to } of view.visibleRanges) {
    const first = doc.lineAt(from).number
    const last = doc.lineAt(to).number
    tree.iterate({
      from, to,
      enter(node) {
        if (node.name === 'FootnoteRef' || node.name === 'FootnoteMark') {
          if (visual || node.from <= lastInline) return false
          lastInline = node.from
          const start = node.from + 2
          const end = node.to - (node.name === 'FootnoteMark' ? 2 : 1)
          ranges.push(
            footnoteDelimiter.range(node.from, start),
            footnoteLabel.range(start, end),
            footnoteDelimiter.range(end, node.to),
          )
          return false
        }
        const formula = node.name === 'DisplayMath' || node.name === 'InlineMath'
        if (formula) {
          if (visual) return false
          const size = node.name === 'InlineMath' ? 1 : 2
          const block = size === 2 && occupiesWholeLines(doc, node.from, node.to)
          if (node.from > lastInline) {
            lastInline = node.from
            const delimiter = Decoration.mark({ class: 'cm-math-delimiter' })
            ranges.push(delimiter.range(node.from, node.from + size), delimiter.range(node.to - size, node.to))
            if (!block) ranges.push(Decoration.mark({ class: 'cm-math-inline' }).range(node.from, node.to))
          }
          if (!block) return false
        } else if (node.name === 'InlineCode' && node.from > lastInline) {
          lastInline = node.from
          ranges.push(Decoration.mark({ class: 'tok-inline-code' }).range(node.from, node.to))
          return false
        } else if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return
        const start = doc.lineAt(node.from).number
        const end = doc.lineAt(node.to).number
        for (let n = Math.max(start, first); n <= Math.min(end, last); n++) {
          if (blockLines.has(n)) continue
          blockLines.add(n)
          const fence = node.name === 'FencedCode' && (n === start || n === end)
          const cls = formula ? 'cm-math-line' : fence ? 'cm-fenced-code-line cm-fenced-code-fence' : 'cm-fenced-code-line'
          ranges.push(Decoration.line({ class: cls }).range(doc.line(n).from))
        }
        return false
      },
    })
    for (let n = Math.max(previousLine + 1, first); n <= last; n++) {
      if (blockLines.has(n)) continue
      const line = doc.line(n)
      const indent = listMarkerIndent(line.text)
      if (indent) ranges.push(Decoration.line({
        attributes: { class: 'cm-list-hanging-indent', style: `--cm-list-indent: ${indent}ch` },
      }).range(line.from))
    }
    previousLine = last
  }
  return Decoration.set(ranges, true)
}

function listMarkerIndent(line: string) {
  return /^(\s*)(?:[-+*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/.exec(line)?.[0].length ?? 0
}
