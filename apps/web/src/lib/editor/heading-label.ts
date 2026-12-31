import { wikilinkSeparator } from '@classy/contracts/link-target'
import type { SyntaxNode } from '@lezer/common'
import { markdownParser } from './markdown'

export function headingLabel(line: string, separator = wikilinkSeparator) {
  const heading = markdownParser.parse(line).topNode.firstChild
  return heading?.name.startsWith('ATXHeading') ? parsedHeadingLabel(line, heading, separator) : ''
}

export function parsedHeadingLabel(line: string, heading: SyntaxNode, separator = wikilinkSeparator) {
  let text = ''
  let cursor = 0
  let wikiEnd = -1
  function replace(from: number, to: number, value = '') {
    text += line.slice(cursor, from) + value
    cursor = to
  }

  heading.toTree().iterate({
    enter(node) {
      const { name, from, to } = node
      if (from < cursor) return false
      switch (name) {
        case 'HeaderMark':
        case 'EmphasisMark':
        case 'StrikethroughMark':
        case 'CodeMark':
        case 'HTMLTag':
          replace(from, to)
          break
        case 'Escape':
          replace(from, from + 1)
          break
        case 'Link':
          // Lezer parses the inner brackets of a wikilink as a shortcut reference.
          if (line[from - 1] === '[' && line[to] === ']') {
            const label = line.slice(from + 1, to - 1)
            const pipe = separator(label)
            const start = Math.max(cursor, from - 1)
            if (pipe < 0 || pipe === label.length - 1) {
              replace(start, to + 1, pipe < 0 ? label : label.slice(0, pipe))
              return false
            }
            // Skip the target, then visit the alias just like a Markdown link label.
            replace(start, from + pipe + 2)
            wikiEnd = to
          }
          break
        case 'LinkMark':
          // Keep nested formatting in the label for traversal, skip the destination.
          if (to === wikiEnd) replace(from, to + 1)
          else replace(from, line[from] === ']' ? node.node.parent!.to : to)
          break
      }
    },
  })
  return (text + line.slice(cursor)).trim()
}
