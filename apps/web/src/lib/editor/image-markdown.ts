import { splitWikilink } from '@classy/contracts/link-target'
import { escapeMarkdownLabel } from './link-format'

export function imageAlt(source: string) {
  if (source.startsWith('![[')) {
    return splitWikilink(source.slice(3, -2)).alias ?? ''
  }
  return source.slice(2, labelEnd(source)).replace(/\\([\\\[\]])/g, '$1')
}

export function withImageAlt(source: string, alt: string) {
  if (source.startsWith('![[')) {
    const { target } = splitWikilink(source.slice(3, -2))
    return '![[' + target + (alt ? '|' + alt : '') + ']]'
  }
  const end = labelEnd(source)
  const suffix = source.slice(end + 1)
  // Shortcut and collapsed references use the original label as the destination.
  const destination = !suffix || suffix === '[]' ? '[' + source.slice(2, end) + ']' : suffix
  return '![' + escapeMarkdownLabel(alt) + ']' + destination
}

// A destination or quoted title can itself contain ](.
function labelEnd(source: string) {
  let depth = 1
  for (let i = 2; i < source.length; i++) {
    if (source[i] === '\\') i++
    else if (source[i] === '[') depth++
    else if (source[i] === ']' && --depth === 0) return i
  }
  return source.length
}
