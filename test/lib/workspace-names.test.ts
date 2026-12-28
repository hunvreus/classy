import { describe, expect, it } from 'vitest'

import { allocateUniqueEntryName, deriveNoteName, displayedNoteName, isReservedHandle, sanitizeEntryName, sanitizeSlug } from '@/lib/workspace/names'

describe('workspace names', () => {
  it('reserves platform route handles', () => {
    expect(isReservedHandle('admin')).toBe(true)
    expect(isReservedHandle('Admin')).toBe(true)
    expect(isReservedHandle('agent')).toBe(true)
    expect(isReservedHandle('Agent')).toBe(true)
    expect(sanitizeSlug('Admin', '')).toBe('admin')
    expect(sanitizeSlug('Agent', '')).toBe('agent')
  })

  it('preserves word hyphens when deriving note names from headings', () => {
    expect(deriveNoteName('# Rich-text mode')).toBe('Rich-text mode')
  })

  it('uses only the leading heading when the next paragraph has no blank line', () => {
    expect(deriveNoteName('# something\nelse')).toBe('something')
  })

  it('uses plain heading labels for generated names and existing auto-named notes', () => {
    const content = '# [[Folder/Note|s**bold**end]]'
    expect(deriveNoteName(content)).toBe('sboldend')
    expect(deriveNoteName('# [**Read** me](https://example.com/a(b))')).toBe('Read me')
    expect(displayedNoteName({ name: '[[Folder Note|s bold end]] 2', content })).toBe('sboldend 2')
    expect(displayedNoteName({ name: 'Custom_name', content })).toBe('Custom_name')
  })

  it('skips leading tables without using cell data or delimiters as a name', () => {
    const empty = '|  |  |\n| --- | --- |\n|  |  |'
    const filled = 'Project | Owner\r\n:--- | ---:\r\nExample | Alex'
    expect(deriveNoteName(empty)).toBe('Untitled')
    expect(deriveNoteName(filled)).toBe('Untitled')
    expect(deriveNoteName(empty + '\n\n' + filled + '\n\n# **Plan**\nDetails')).toBe('Plan')
    expect(deriveNoteName(filled + '\r\n\r\nProject notes')).toBe('Project notes')
    expect(deriveNoteName('One | Two\nOrdinary text')).toBe('One | Two Ordinary text')
    const content = empty + '\n\nProject notes'
    expect(displayedNoteName({ name: '| | | | --- | --- | | | | 2', content })).toBe('Project notes 2')
    expect(displayedNoteName({ name: 'My file', content })).toBe('My file')
  })

  it('excludes embedded images, filenames and alt text from automatic titles', () => {
    const content = '| A | B |\n| --- | --- |\n\nNotes\n![[folder/Photo 1.png]]'
    expect(deriveNoteName(content)).toBe('Notes')
    expect(displayedNoteName({ name: 'Notes ![[folder Photo 1.png]]', content })).toBe('Notes')
    expect(deriveNoteName('![Cover](photo(1).png)\n\n# **Report** ![[x.png|Caption]]')).toBe('Report')
    expect(deriveNoteName('# ![Cover](cover.png)\n\nActual title')).toBe('Actual title')
    expect(deriveNoteName('![[file.png|Caption]]\n\n![Alt](file.png)')).toBe('Untitled')
    expect(deriveNoteName('A ![caption](image.png) and [link](url)')).toBe('A and link')
  })

  it('strips markdown list markers when deriving note names', () => {
    expect(deriveNoteName('- Rich-text mode')).toBe('Rich-text mode')
  })

  it('caps entry names by UTF-8 byte length', () => {
    const name = sanitizeEntryName('a'.repeat(400))

    expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(180)
  })

  it('keeps duplicate suffixes when capped names collide', () => {
    const name = sanitizeEntryName('a'.repeat(400))
    const duplicate = allocateUniqueEntryName(name, [name])

    expect(duplicate.endsWith(' 1')).toBe(true)
    expect(new TextEncoder().encode(duplicate).byteLength).toBeLessThanOrEqual(180)
    expect(duplicate).not.toBe(name)
  })

  it('never splits a multibyte character to fit a duplicate suffix', () => {
    const name = 'a'.repeat(175) + '🌙'
    expect(sanitizeEntryName(name)).toBe(name)
    expect(allocateUniqueEntryName(name, [name])).toBe('a'.repeat(175) + ' 1')
  })

  it('keeps multi-digit duplicate suffixes inside the entry name cap', () => {
    const name = sanitizeEntryName('a'.repeat(400))
    const siblings = [name]
    for (let index = 1; index < 100; index += 1) {
      siblings.push(allocateUniqueEntryName(name, siblings))
    }
    const duplicate = allocateUniqueEntryName(name, siblings)

    expect(duplicate.endsWith(' 100')).toBe(true)
    expect(new TextEncoder().encode(duplicate).byteLength).toBeLessThanOrEqual(180)
  })
})
