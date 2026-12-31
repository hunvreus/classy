import { decodeLinkPath } from '@classy/contracts/link-target'
import { headingLabel, parsedHeadingLabel } from './heading-label'
import { markdownParser, stripFrontmatter } from './markdown'

export type Heading = { level: number; line: number; text: string; slug: string }

function headingSlug(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section'
}

export function headingFragment(heading: Heading, wiki: boolean) {
  // A duplicate or syntax character needs an unambiguous destination even in a wikilink.
  return wiki && heading.slug === headingSlug(heading.text) && !/[\[\]|#%]/.test(heading.text)
    ? heading.text : heading.slug
}

// The outline, link picker and navigation must agree on duplicate headings.
export function documentHeadings(content: string, label: (line: string) => string = headingLabel): Heading[] {
  const body = stripFrontmatter(content)
  const headings: Heading[] = []
  const used = new Set<string>()
  const counts = new Map<string, number>()
  let line = 1
  let offset = 0
  for (let node = markdownParser.parse(body).topNode.firstChild; node; node = node.nextSibling) {
    const match = /^(ATX|Setext)Heading([1-6])$/.exec(node.name)
    if (!match) continue
    const source = body.slice(node.from, node.to)
    const text = match[1] === 'Setext'
      ? label('# ' + source.slice(0, source.lastIndexOf('\n')).replace(/\s+/g, ' '))
      : label === headingLabel ? parsedHeadingLabel(source, node) : label(source)
    if (!text) continue
    const start = content.length - body.length + node.from
    for (; offset < start; offset++) if (content[offset] === '\n') line++
    const base = headingSlug(text)
    let suffix = counts.get(base) ?? 0
    let slug = suffix ? base + '-' + suffix : base
    while (used.has(slug)) slug = base + '-' + ++suffix
    counts.set(base, suffix + 1)
    used.add(slug)
    headings.push({ level: Number(match[2]), line, text, slug })
  }
  return headings
}

export function findHeading(headings: Heading[], fragment: string) {
  const value = decodeLinkPath(fragment).trim().toLowerCase()
  return headings.find(heading => heading.slug === value) ??
    headings.find(heading => heading.text.toLowerCase() === value)
}

export function headingLine(content: string, fragment: string) {
  const current = findHeading(documentHeadings(content), fragment)
  if (current || !(content.includes('/|') || content.includes('[[|'))) return current?.line
  // Reproduce the old labels only for a previously copied URL. Rebuild the
  // full outline so duplicate suffixes still point to the original lines.
  const previous = documentHeadings(content, line => headingLabel(line, value => value.indexOf('|')))
  return findHeading(previous, fragment)?.line
}
