import {
  DocInput,
  Language,
  LanguageSupport,
  ParseContext,
  syntaxTree,
  syntaxTreeAvailable,
} from '@codemirror/language'
import { yamlFrontmatter } from '@codemirror/lang-yaml'
import { StateField, type Text, type Transaction } from '@codemirror/state'
import {
  NodeType,
  Parser,
  Tree,
  TreeFragment,
  type Input,
  type PartialParse,
  type SyntaxNode,
  type TreeBuffer,
} from '@lezer/common'
import { mathBlockLimit, mathFence } from './code-features'
import { frontmatter } from './frontmatter'
import { frontmatterNode, singleEdit } from './helpers'
import { lineEnd } from './line-endings'

// A newly completed closing fence can turn several old paragraphs into one
// equation. Only reopen a candidate within the parser's lookahead window.
function mathRestart(doc: Text, fragment: TreeFragment) {
  const { from, to, tree, offset } = fragment
  const start = Math.max(from, to - mathBlockLimit)
  const prefix = doc.sliceString(start, to)
  let end = prefix.length
  while (end >= 2) {
    const i = prefix.lastIndexOf('$$', end - 2)
    if (i < 0) break
    const line = doc.lineAt(start + i)
    if (mathFence.test(line.text)) {
      const node = tree.resolveInner(start + i + offset + 1)
      return node.name === 'DisplayMath' ? to : line.from
    }
    end = line.from - start
  }
  return to
}

function markdownFragments(input: Input, fragments: readonly TreeFragment[], headerStart?: number) {
  const reusable: TreeFragment[] = []
  for (const fragment of fragments) {
    if (frontmatterNode(fragment.tree)?.from !== headerStart) continue
    if (fragment.openEnd && input instanceof DocInput) {
      const line = input.doc.lineAt(fragment.to)
      const previous = line.number > 1 ? input.doc.line(line.number - 1) : null
      // GFM also looks one line beyond a possible table header.
      const end = Math.min(mathRestart(input.doc, fragment), previous?.text.includes('|') ? previous.from : fragment.to)
      if (end < fragment.to) {
        const { from, tree, offset, openStart } = fragment
        if (from < end) reusable.push(new TreeFragment(from, end, tree, offset, openStart, true))
        continue
      }
    }
    reusable.push(fragment)
  }
  return reusable
}

// Keep parser setup and its private state field together. A full parse is the
// default. Only an edit with a known, unchanged block boundary can skip it.
export function noteLanguage(body: LanguageSupport) {
  const metadata = yamlFrontmatter({ content: body }).language
  const parser = new NoteParser(body.language.parser, metadata.parser)
  return [editedBlock, new LanguageSupport(new Language(body.language.data, parser, [], 'markdown'), body.support)]
}

class NoteParser extends Parser {
  constructor(
    readonly markdown: Parser,
    readonly metadata: Parser,
  ) {
    super()
  }

  createParse(...args: Parameters<Parser['createParse']>) {
    const [input, fragments, ranges] = args
    const full = ranges.length === 1 && ranges[0].from === 0 && ranges[0].to === input.length
    const header = full ? frontmatter(input) : undefined
    if (!header && full) {
      const patch = reparseBlock(input, fragments, this.markdown)
      if (patch) return patch
    }
    const reusable = markdownFragments(input, fragments, header?.from)
    if (header?.from) return afterBom(this.metadata.startParse(input, reusable, [{ from: 1, to: input.length }]))
    return (header ? this.metadata : this.markdown).startParse(input, reusable, ranges)
  }
}

// Lezer returns offsets relative to the first input range. Keep the BOM
// outside YAML and restore its UTF-16 position in the resulting document.
function afterBom(parse: PartialParse): PartialParse {
  return {
    get parsedPos() {
      return parse.parsedPos
    },
    get stoppedAt() {
      return parse.stoppedAt
    },
    stopAt(pos) {
      parse.stopAt(pos)
    },
    advance() {
      const tree = parse.advance()
      return (
        tree &&
        new Tree(
          tree.type,
          tree.children,
          tree.positions.map((pos) => pos + 1),
          tree.length + 1,
          tree.propValues,
        )
      )
    },
  }
}

const maxLine = 4096
type BlockEdit = { tree: Tree; node: SyntaxNode; source: string }

function blank(doc: Text, number: number) {
  return number < 1 || number > doc.lines || /^[ \t]*\r?$/.test(doc.line(number).text)
}

// The parser sees one isolated paragraph, or a row with its real header and
// alignment rule. Edits crossing a newline, CRLF or another block fall back.
function localEdit(tr: Transaction): BlockEdit | undefined {
  const { startState, newDoc } = tr
  if (!tr.docChanged || !syntaxTreeAvailable(startState)) return
  const edit = singleEdit(tr.changes)
  if (!edit || edit.to - edit.from + edit.inserted > maxLine) return
  const { from, to, inserted } = edit
  const line = startState.doc.lineAt(from)
  const after = newDoc.lineAt(from)
  if (line.length > maxLine || after.length > maxLine || to > line.to || from + inserted > after.to) return
  if (startState.sliceDoc(from, to).includes('\r') || newDoc.sliceString(from, from + inserted).includes('\r'))
    return

  const tree = syntaxTree(startState)
  if (tree.length !== startState.doc.length || frontmatterNode(tree)) return
  const block = tree.topNode.childAfter(line.from)
  if (!block?.tree || block.from > from) return
  if (block.name === 'Paragraph') {
    if (block.from !== line.from || block.to !== line.to) return
    if (!/^\p{L}/u.test(line.text) || !/^\p{L}/u.test(after.text)) return
    if (!blank(newDoc, line.number - 1) || !blank(newDoc, line.number + 1)) return
    return { tree, node: block, source: after.text }
  }

  if (block.name !== 'Table' || from === line.from || !line.text.startsWith('|')) return
  const row = block.childAfter(line.from)
  if (!row || row.from !== line.from || (row.to !== line.to && row.to !== lineEnd(line))) return
  const rule = block.getChild('TableDelimiter')
  if (!rule || rule.to - block.from > maxLine) return
  if (row.name === 'TableHeader' && blank(newDoc, line.number - 1)) {
    return { tree, node: row, source: newDoc.sliceString(block.from, newDoc.line(line.number + 1).to) }
  }
  if (row.name === 'TableRow') {
    const header = newDoc.sliceString(block.from, newDoc.lineAt(rule.to).to + 1)
    return { tree, node: row, source: header + after.text }
  }
}

const editedBlock = StateField.define<BlockEdit | undefined>({
  create: () => undefined,
  update: (_, tr) => localEdit(tr),
})

// Escaping or deleting a pipe can invalidate the whole table. A changed
// number of delimiters or a missing closing pipe requires a normal parse.
function replacement({ node, source }: BlockEdit, parser: Parser) {
  const parsed = parser.parse(source).topNode.firstChild
  if (!parsed || parsed.from !== 0 || parsed.to !== source.length) return
  if (node.name === 'Paragraph') return parsed.type === node.type ? parsed.toTree() : undefined
  if (parsed.name !== 'Table') return
  const row = node.name === 'TableHeader' ? parsed.firstChild : parsed.lastChild
  if (!row || row.type !== node.type) return
  const before = node.getChildren('TableDelimiter')
  const after = row.getChildren('TableDelimiter')
  if (before.length === after.length && before.at(-1)?.to === node.to && after.at(-1)?.to === row.to)
    return row.toTree()
}

// The first edit in a packed buffer gives its rows new tree identities.
// Later edits can reuse them. Other buffers stay packed throughout.
function unpack(buffer: TreeBuffer) {
  const group = new Tree(NodeType.none, [buffer], [0], buffer.length)
  const children: Tree[] = [],
    positions: number[] = []
  for (let node = group.topNode.firstChild; node; node = node.nextSibling) {
    children.push(node.toTree())
    positions.push(node.from)
  }
  return new Tree(NodeType.none, children, positions, buffer.length).balance()
}

// Copy the path to the changed block or row. Reuse sibling trees at their new offsets.
function replace(tree: Tree, from: number, old: SyntaxNode, block: Tree): Tree | null {
  if (!from && tree.type === old.type && tree.length === old.to - old.from) return block
  if (!tree.type.isAnonymous && tree.type.name !== 'Document' && tree.type.name !== 'Table') return null
  const i = tree.positions.findIndex((pos, i) => pos <= from && from < pos + tree.children[i].length)
  if (i < 0) return null
  const child = tree.children[i]
  const changed = replace(child instanceof Tree ? child : unpack(child), from - tree.positions[i], old, block)
  if (!changed) return null
  const children = tree.children.slice()
  children[i] = changed
  const delta = changed.length - child.length
  const positions = tree.positions.map((pos, k) => (k > i ? pos + delta : pos))
  return new Tree(tree.type, children, positions, tree.length + delta, tree.propValues)
}

// Local edits preserve headings, line numbers, link definitions and table
// separators. Share a weak key, never a chain of previous trees or text.
const revisions = new WeakMap<Tree, object>()

export function blockRevision(tree: Tree) {
  const existing = revisions.get(tree)
  if (existing) return existing
  const revision = {}
  revisions.set(tree, revision)
  return revision
}

// Map a projection only if the local reparse succeeded and neither version
// contains syntax it displays. A normal parse always starts a new revision.
export function unchangedSyntax(tr: Transaction, matches: (tree: Tree) => boolean) {
  const edit = tr.state.field(editedBlock, false)
  if (!edit) return false
  const tree = syntaxTree(tr.state)
  if (tree === edit.tree || blockRevision(tree) !== blockRevision(edit.tree)) return false
  const before = edit.node
  const block = tree.topNode.childAfter(before.from)
  const after = block?.name === 'Table' ? block.childAfter(before.from) : block
  return !!after && !matches(before.toTree()) && !matches(after.toTree())
}

function reparseBlock(input: Input, fragments: readonly TreeFragment[], parser: Parser): PartialParse | null {
  const state = ParseContext.get()?.state
  if (!state || !(input instanceof DocInput) || input.doc !== state.doc) return null
  const edit = state.field(editedBlock, false)
  if (!edit || !fragments.length || fragments.some((f) => f.tree !== edit.tree)) return null
  const next = replacement(edit, parser)
  if (!next) return null
  const result = replace(edit.tree, edit.node.from, edit.node, next)
  if (!result || result.length !== input.length) return null
  revisions.set(result, blockRevision(edit.tree))
  let stoppedAt: number | null = null
  return {
    parsedPos: input.length,
    get stoppedAt() {
      return stoppedAt
    },
    stopAt(pos: number) {
      stoppedAt = pos
    },
    advance: () => result,
  }
}
