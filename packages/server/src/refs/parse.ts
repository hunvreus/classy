import { splitWikilink } from '@classy/contracts/link-target'
import { isExternalHref } from '@classy/contracts/workspace-links'
import { markdownParser, stripFrontmatter } from '@/lib/editor/markdown'

export type ParsedRef = {
  kind: 'embed' | 'image' | 'link'
  syntax: 'markdown' | 'wikilink'
  rawHref: string
  anchorStart: number
  anchorEnd: number
  wiki?: { from: number; to: number; alias: string; fragment: string }
}

const literalNodes = new Set([
  'CodeBlock', 'FencedCode', 'InlineCode', 'HTMLBlock', 'HTMLTag',
  'CommentBlock', 'Comment', 'LinkTitle', 'URL',
])

// Older notes contain unquoted paths with spaces. Lezer recognizes just
// the bracketed label in this case. Keep the fallback local to that label.
function spacedDestination(source: string, open: number) {
  if (source[open] !== '(' || source[open + 1] === '<') return
  let depth = 1
  for (let i = open + 1; i < source.length; i++) {
    const ch = source[i]
    if (ch === '\n' || ch === '\r' || ch === '[') break
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '(') depth++
    if (ch !== ')' || --depth !== 0) continue
    const raw = source.slice(open + 1, i)
    const value = raw.replace(/\s+["'][^"']*["']\s*$/, '').trim()
    if (!value || !/\s/.test(value)) return
    const from = open + 1 + raw.indexOf(value)
    return { from, to: from + value.length }
  }
}

function escaped(source: string, index: number) {
  let start = index
  while (source[start - 1] === '\\') start--
  return (index - start) % 2 !== 0
}

// All offsets refer to the unmodified document. Only the path is replaced,
// so headings, labels, titles and surrounding Markdown survive a rename.
export function parseRefs(content: string): ParsedRef[] {
  if (!content.includes('[')) return []
  const source = stripFrontmatter(content)
  const offset = content.length - source.length
  const wiki: ParsedRef[] = []
  const markdown: ParsedRef[] = []
  // Mask wikilinks for Lezer so an embedded image can be a link label.
  const masked = source.replace(/(!?)\[\[([^\[\]\r\n]+)\]\]/g,
    (match, bang: string, value: string, index: number) => {
      const { target: href, alias } = splitWikilink(value)
      const target = href.split('#', 1)[0]
      const rawHref = target.trim()
      if (!rawHref || escaped(source, index)) return match
      const from = offset + index
      const anchorStart = from + bang.length + 2 + target.length - target.trimStart().length
      wiki.push({
        syntax: 'wikilink', kind: bang ? 'embed' : 'link', rawHref,
        anchorStart, anchorEnd: anchorStart + rawHref.length,
        wiki: { from, to: from + match.length, alias: alias ?? '', fragment: href.slice(target.length) },
      })
      return 'x'.repeat(match.length)
    })

  let next = 0
  function keepWikiBefore(position: number) {
    while (next < wiki.length && wiki[next].anchorStart < offset + position) markdown.push(wiki[next++])
  }
  markdownParser.parse(masked).iterate({
    enter(node) {
      if (literalNodes.has(node.name)) {
        keepWikiBefore(node.from)
        while (next < wiki.length && wiki[next].anchorStart < offset + node.to) next++
        return false
      }
      if (node.name !== 'Image' && node.name !== 'Link' && node.name !== 'LinkReference') return
      const url = node.node.getChild('URL') ?? spacedDestination(masked, node.to)
      if (!url) return
      const angle = source[url.from] === '<' && source[url.to - 1] === '>'
      const from = url.from + Number(angle)
      const href = source.slice(from, url.to - Number(angle))
      const rawHref = isExternalHref(href) ? href : href.split(/[?#]/, 1)[0]
      if (!rawHref) return
      const anchorStart = offset + from
      markdown.push({
        syntax: 'markdown', kind: node.name === 'Image' ? 'image' : 'link', rawHref,
        anchorStart, anchorEnd: anchorStart + rawHref.length,
      })
    },
  })
  keepWikiBefore(source.length)
  return markdown.sort((a, b) => a.anchorStart - b.anchorStart)
}
