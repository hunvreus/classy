import { expect, it } from 'vitest'
import { matchesHeader, propertyEdits } from '@/lib/editor/property-edits'
import { compatibleHint } from '@/lib/editor/property-hints'
import { readProperties, validReference } from '@/lib/editor/property-values'

const header = { start: 0, source: 'a: 1\n', offset: 4, length: 13 }

it('requires the complete header snapshot for a property write', () => {
  expect(matchesHeader(header, { ...header })).toBe(true)
  expect(matchesHeader(header, { ...header, source: 'a: 1\nb: 2\n', length: 18 })).toBe(false)
  expect(matchesHeader(header, { ...header, length: 12 })).toBe(false)
  expect(matchesHeader(header)).toBe(false)
  expect(matchesHeader({ start: 0, source: '', offset: 0, length: 0 }, header)).toBe(false)
})

it('moves a complete nested value and preserves adjacent comments', () => {
  const source = 'a: 1 # first\nb:\n  key: 2\n  # second\n'
  const [a, b] = readProperties(source)!
  const edits = propertyEdits({ start: 0, source, offset: 4, length: source.length + 8 })
  expect(edits.move(a, b)).toEqual({ from: 4, to: 4 + source.length, insert: 'b:\n  key: 2\n  # second\na: 1 # first\n' })
  expect(edits.move(b, a)).toEqual(edits.move(a, b))
})

it.each(['image', 'file', 'url'] as const)('rejects malformed addresses before inferring %s from a suffix', type => {
  expect(validReference(type, 'http://bad host/photo.png')).toBe(false)
  expect(validReference(type, 'https://example.org/')).toBe(true)
})

it.each(['2026-04-01', '2026-04-01T10:15', 'pic.png', 'report.pdf', 'https://example.org'])('prefers new YAML over a stale text hint for %s', value => {
  const [row] = readProperties('key: ' + value + '\n')!
  expect(compatibleHint(row, 'text')).toBeUndefined()
})
