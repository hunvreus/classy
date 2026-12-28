import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { propertyEdit, readProperties, referenceProperty, textProperty, yamlText } from '@/lib/editor/property-values'

function edit(source: string, input: string, index = 0) {
  const row = readProperties(source)![index]
  if (row.type === 'yaml') throw new Error('Read-only property')
  const { from, to, insert } = propertyEdit(source, row, textProperty(input))
  return source.slice(0, from) + insert + source.slice(to)
}

it('preserves whitespace and large numbers inside an imported object when editing an adjacent field', () => {
  const source = 'author:\n  name: Ann\n  id: 9007199254740993\n  bio: |+\n    text  \n\n\nnext: yes # keep\n'
  const updated = edit(source, 'no', 1)
  expect(updated).toBe(source.replace('yes', 'no'))
  expect(parse(updated).author).toEqual(parse(source).author)
  expect(readProperties('id: 9007199254740993\n')![0].value).toBe('9007199254740993')
})

it.each(['meta: # config\n  ', 'meta:\n  # config\n  '])('keeps comments in %s through repeated edits', prefix => {
  const source = prefix + 'old\ntitle: Draft\n'
  const updated = edit(edit(source, 'new'), 'final')
  expect(updated).toBe(source.replace('old', 'final'))
})

it.each(['key: *missing', 'bad: [', 'one: 1\n---\nother: 2'])('rejects unsupported headers %s', value => {
  expect(readProperties(value)).toBeNull()
})

it.each(['---', '...'])('keeps %s inline in names and before comments', value => {
  expect(parse(yamlText(value) + ': ok')).toEqual({ [value]: 'ok' })
  expect(parse(edit('key: old # keep\n', value))).toEqual({ key: value })
})

it.each(["photos/Ann's #1.jpg", '[draft] cover.png', 'docs/v1: spec.pdf', 'https://example.org'])('distinguishes references from explicit text for %s', value => {
  const rows = readProperties('link: ' + referenceProperty(value) + '\ntext: ' + textProperty(value) + '\n')!
  expect(rows[0].type).not.toBe('text')
  expect(rows[1].type).toBe('text')
  expect(rows.map(row => row.value)).toEqual([value, value])
})

it('keeps integers outside the number input range read-only', () => {
  const raw = '9'.repeat(320)
  expect(readProperties('id: ' + raw + '\n')![0]).toMatchObject({ type: 'yaml', raw })
})

it.each(['Makefile', 'src/LICENSE', 'settings.xyz'])('round trips an explicit file path %s', path => {
  const encoded = referenceProperty(path)
  const [row] = readProperties('file: ' + encoded + '\n')!
  expect(row.type).toBe('file')
  expect(row.value).toBe('./' + path)
  expect(readProperties('title: ' + textProperty(path) + '\n')![0].type).toBe('text')
})
