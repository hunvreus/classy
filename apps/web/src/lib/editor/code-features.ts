import { GFM, Table, type MarkdownConfig } from '@lezer/markdown'
import { syntaxTree } from '@codemirror/language'
import type { Range } from '@codemirror/state'
import { Decoration, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { Tag, styleTags, tags } from '@lezer/highlight'

export const listMarkTag = Tag.define(tags.processingInstruction)
export const linkMarkTag = Tag.define(tags.processingInstruction)
export const linkUrlTag = Tag.define(tags.url)
export const linkTextTag = Tag.define(tags.content)
export const codeBlockTextTag = Tag.define(tags.content)

// Classy retains CR for Yjs offsets. Give GFM a logical line when matching
// a table separator, without shifting any subsequent source positions.
const windowsTables: MarkdownConfig = {
  ...Table,
  parseBlock: Table.parseBlock?.map(parser => ({
    ...parser,
    leaf(cx, leaf) {
      const table = parser.leaf?.(cx, leaf)
      if (!table) return null
      const next = table.nextLine.bind(table)
      table.nextLine = (context, line, block) => {
        // Only the separator needs special parsing. Keep later rows linear.
        table.nextLine = next
        const text = line.text
        const header = block.content
        if (!text.endsWith('\r') && !header.endsWith('\r')) return next(context, line, block)
        line.text = text.replace(/\r$/, '')
        block.content = header.replace(/\r$/, '')
        try {
          return next(context, line, block)
        } finally {
          block.content = header
          line.text = text
        }
      }
      return table
    },
  })),
}

const math: MarkdownConfig = {
  defineNodes: ['InlineMath', 'DisplayMath'],
  parseInline: [{
    name: 'Math',
    parse(cx, char, pos) {
      if (char !== 36 || cx.char(pos - 1) === 36) return -1
      const display = cx.char(pos + 1) === 36
      const start = pos + (display ? 2 : 1)
      if (!display && /\s/.test(cx.slice(start, start + 1))) return -1
      for (let i = start; i < cx.end && i - start < 8192; i++) {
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
const notes: MarkdownConfig = {
  defineNodes: [{ name: 'FootnoteDefinition', block: true }, 'FootnoteMark', 'FootnoteRef'],
  parseBlock: [{
    name: 'FootnoteDefinition',
    before: 'LinkReference',
    endLeaf: (_, line) => /^ {0,3}\[\^[^\]\s]+\]:/.test(line.text),
    parse(cx, line) {
      const mark = /^( {0,3})(\[\^[^\]\s]+\]:)/.exec(line.text)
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
    name: 'FootnoteRef',
    before: 'Link',
    parse(cx, char, pos) {
      if (char !== 91 || cx.char(pos + 1) !== 94) return -1
      const mark = /^\[\^[^\]\s]+\](?!\()/.exec(cx.slice(pos, Math.min(cx.end, pos + 1000)))
      return mark ? cx.addElement(cx.elt('FootnoteRef', pos, pos + mark[0].length)) : -1
    },
  }],
}

export const markdownExtensions = [
  notes,
  math,
  ...GFM.map(extension => extension === Table ? windowsTables : extension),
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
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = decorate(update.view)
    }
  },
}), { decorations: plugin => plugin.decorations })

function decorate(view: EditorView) {
  const { doc } = view.state
  const tree = syntaxTree(view.state)
  const ranges: Range<Decoration>[] = []
  const code = new Set<number>()
  let previousLine = 0
  let lastInline = -1

  // Folded or very long lines can split a syntax node across visible ranges.
  for (const { from, to } of view.visibleRanges) {
    const first = doc.lineAt(from).number
    const last = doc.lineAt(to).number
    tree.iterate({
      from, to,
      enter(node) {
        if (node.name === 'InlineCode' && node.from > lastInline) {
          lastInline = node.from
          ranges.push(Decoration.mark({ class: 'tok-inline-code' }).range(node.from, node.to))
        }
        if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return
        const start = doc.lineAt(node.from).number
        const end = doc.lineAt(node.to).number
        for (let n = Math.max(start, first); n <= Math.min(end, last); n++) {
          if (code.has(n)) continue
          code.add(n)
          const fence = node.name === 'FencedCode' && (n === start || n === end)
          const cls = fence ? 'cm-fenced-code-line cm-fenced-code-fence' : 'cm-fenced-code-line'
          ranges.push(Decoration.line({ class: cls }).range(doc.line(n).from))
        }
        return false
      },
    })
    for (let n = Math.max(previousLine + 1, first); n <= last; n++) {
      if (code.has(n)) continue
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
