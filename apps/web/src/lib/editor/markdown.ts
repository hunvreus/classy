import { GFM, parser } from '@lezer/markdown'

export const markdownParser = parser.configure(GFM)

export function stripFrontmatter(content: string) {
  return content.replace(/^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)/, '')
}

// Title discovery normally stops at the first block. Avoid allocating
// and trimming every paragraph in the rest of the note on each keystroke.
export function* splitBlocks(content: string) {
  let from = 0
  for (const match of content.matchAll(/\n\s*\n/g)) {
    const block = content.slice(from, match.index).trim()
    if (block) yield block
    from = match.index + match[0].length
  }
  const last = content.slice(from).trim()
  if (last) yield last
}

export function stripMarkdown(content: string) {
  return content
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/^\s{0,3}[-*_]{3,}\s*$/gm, '')
    .replace(/[`*_~>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
