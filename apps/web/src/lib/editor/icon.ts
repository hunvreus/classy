import type { IconComponent } from '@/components/icons'

const svgNamespace = 'http://www.w3.org/2000/svg'

// CodeMirror owns these nodes. Use the same Hugeicons glyphs as React without
// rendering HTML strings or loading React's server renderer in the browser.
export function editorIcon({ glyph, symbol, strokeWidth }: IconComponent, className = '', size = 24) {
  const svg = document.createElementNS(svgNamespace, 'svg')
  svg.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns', svgNamespace)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('color', 'currentColor')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', String(strokeWidth))
  svg.setAttribute('class', className)
  svg.setAttribute('aria-hidden', 'true')
  svg.dataset.symbol = symbol
  for (const [tag, attributes] of glyph) {
    const node = document.createElementNS(svgNamespace, tag)
    for (const [key, value] of Object.entries({ ...attributes, stroke: 'currentColor', strokeWidth })) {
      if (key === 'key') continue
      const name = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())
      node.setAttribute(name, String(value))
    }
    svg.append(node)
  }
  return svg
}
