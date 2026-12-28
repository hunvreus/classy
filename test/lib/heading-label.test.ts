import { expect, it } from 'vitest'
import { headingLabel } from '@/lib/editor/heading-label'
import { documentHeadings, findHeading, headingLine } from '@/lib/editor/headings'

it('builds heading names and anchors from the alias after a raw table filename', () => {
  const path = 'Folder/| | | | --- | --- | | | 2025-07-08 | Budget -'
  const headings = documentHeadings(`# [[${path}|**My report**]]\n\n## My report`)
  expect(headings.map(({ text, slug }) => [text, slug])).toEqual([
    ['My report', 'my-report'], ['My report', 'my-report-1'],
  ])
  expect(findHeading(headings, 'my-report')).toBe(headings[0])
})

it('opens previously copied fragments without guessing from partial names', () => {
  const title = '# [[Folder/| | | --- | --- | Data|Report]]'
  const doc = ['Intro', '', title, '', title].join('\n')
  expect(headingLine(doc, 'report')).toBe(3)
  expect(headingLine(doc, 'report-1')).toBe(5)
  expect(headingLine(doc, '------------datareport-1')).toBe(5)
  expect(headingLine(doc, '------anotherreport')).toBeUndefined()
  expect(headingLine(doc + '\n\n# ------------datareport', '------------datareport')).toBe(7)
})

it('indexes actual headings with source lines, stable anchors and readable aliases', () => {
  const headings = documentHeadings([
    '---', '# metadata', '---', '# [First](doc) **steps**', '~~~', '# code', '~~~',
    '## First steps', '## First steps-1', '', 'Café', '----', '', '### [[Other|Final]]',
  ].join('\r\n'))
  expect(headings.map(h => [h.line, h.slug])).toEqual([
    [4, 'first-steps'], [8, 'first-steps-1'], [9, 'first-steps-1-1'], [11, 'café'], [14, 'final'],
  ])
  expect(findHeading(headings, 'First%20steps')).toBe(headings[0])
  expect(findHeading(headings, 'first-steps-1')).toBe(headings[1])
  expect(findHeading(headings, 'caf%C3%A9')).toBe(headings[3])
  expect(findHeading(headings, 'removed')).toBeUndefined()
})

it.each([
  ['## **Hello** _world_ ~~again~~', 'Hello world again'],
  ['# [**Read** this](https://example.com/a(b) "title")', 'Read this'],
  ['### [[Project|Notes]] and [[Intro]]', 'Notes and Intro'],
  ['# [[Folder/Note|First | Second]]', 'First | Second'],
  ['# [[Folder/Note#A/|First | Second]]', 'First | Second'],
  ['# [[https://example.org/|First | Second]]', 'First | Second'],
  ['# [[Folder/%7Cfoo%7C|First | Second]]', 'First | Second'],
  ['# [[Folder/Note|s**bold**end]]', 'sboldend'],
  ['# **[[Note|_Read_ ~~this~~]]** and [[Next|**now**]]', 'Read this and now'],
  ['# ![[Image|**Diagram**]] and [[Note|`**raw**`]]', 'Diagram and **raw**'],
  ['# [[Note|]]', 'Note'],
  ['# C# and `a_b` ##', 'C# and a_b'],
  ['# `[[raw]]` and `**bold**`', '[[raw]] and **bold**'],
  ['## #', ''],
  ['# ![Diagram](diagram.png)', 'Diagram'],
  ['# [## example](google.com)', '## example'],
])('uses visible text for %s', (line, expected) => {
  expect(headingLabel(line)).toBe(expected)
})
