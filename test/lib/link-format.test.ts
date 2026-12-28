import { describe, expect, it } from 'vitest'

import { formatInternalLink, linkDestination, resolveEditorTarget, workspaceFiles } from '@/lib/editor/link-format'

const targets = [
  {
    kind: 'note' as const,
    label: 'Intro',
    path: 'projects',
  },
  {
    kind: 'note' as const,
    label: 'Intro',
    path: 'archive',
  },
  {
    kind: 'file' as const,
    label: 'Diagram 1.png',
    path: 'assets/Diagram 1.png',
    contentType: 'image/png',
  },
]

describe('internal link formatting', () => {
  it('uses workspace-root paths by default', () => {
    expect(formatInternalLink(targets[0], targets, { path: 'absolute', syntax: 'wikilink' })).toBe(
      '[[projects/Intro]]',
    )
  })

  it('can use paths relative to the current note', () => {
    expect(
      formatInternalLink(targets[0], targets, {
        currentFolderPath: 'projects/current',
        path: 'relative',
        syntax: 'wikilink',
      }),
    ).toBe('[[../Intro]]')
  })

  it('uses the full path for ambiguous shortest links', () => {
    expect(formatInternalLink(targets[1], targets, { path: 'shortest', syntax: 'wikilink' })).toBe(
      '[[archive/Intro]]',
    )
  })

  it('formats markdown image links', () => {
    expect(formatInternalLink(targets[2], targets, { path: 'absolute', syntax: 'markdown' })).toBe(
      '![Diagram 1.png](assets/Diagram%201.png)',
    )
  })

  it('keeps punctuation readable and escapes pipes in wikilink filenames', () => {
    const target = {
      kind: 'note' as const,
      label: 'Notes, plans; ideas | goals',
      path: 'Whatever',
    }

    expect(formatInternalLink(target, [target], { path: 'absolute', syntax: 'wikilink' })).toBe(
      '[[Whatever/Notes, plans; ideas %7C goals]]',
    )
  })
})

it('uses workspace paths without embedding a suggested image', () => {
  const image = {kind: 'file' as const, label: 'Photo (1).png', path: 'media/Photo (1).png'}
  expect(linkDestination(image, [image], {syntax: 'markdown', path: 'relative', currentFolderPath: 'notes'}))
    .toBe('../media/Photo%20%281%29.png')
  expect(linkDestination(image, [image], {syntax: 'wikilink', path: 'shortest'})).toBe('Photo (1).png')
})

it('disambiguates case and .md aliases the same way as the index', () => {
  const note = { kind: 'note' as const, label: 'Ideas', path: 'Work' }
  const file = { kind: 'file' as const, label: 'ideas.md', path: 'files/ideas.md' }
  const choices = [note, { ...note, label: 'ideas', path: 'Home' }, file]
  const format = { syntax: 'wikilink', path: 'shortest' } as const
  expect(formatInternalLink(note, choices, format)).toBe('[[Work/Ideas]]')
  expect(formatInternalLink(file, choices, format)).toBe('[[files/ideas.md]]')
})

it('roots a workspace path when a nearer relative target would shadow it', () => {
  const root = { label: 'Ideas', path: '' }
  const choices = [root, { label: 'ideas', path: 'Work' }]
  for (const path of ['absolute', 'shortest'] as const) {
    expect(linkDestination(root, choices, { currentFolderPath: 'Work', path, syntax: 'markdown' })).toBe('/Ideas')
  }
})

it('opens the selected note from a relative or encoded wikilink without matching folder names', () => {
  const selected = { label: 'Ideas #1', path: 'Work' }
  const choices = [{ label: 'Ideas #1', path: 'Home' }, selected]
  expect(resolveEditorTarget(choices, 'Work')).toBeUndefined()
  expect(resolveEditorTarget(choices, '../Work/ideas %231.md#section|alias', 'Home')).toBe(selected)
  expect(resolveEditorTarget(choices, 'ideas %231', 'Work')).toBe(selected)
  const legacy = { label: '| A | B | --- | --- | Data', path: 'Work' }
  expect(resolveEditorTarget([legacy], 'Work/| A | B | --- | --- | Data|Report')).toBe(legacy)
})

it('uses the same path precedence for image previews and excludes external sources', () => {
  const entry = { kind: 'file' as const, id: '1', label: 'A B.jpg', url: '/api/workspaces/w/files/1/content' }
  const local = { ...entry, path: 'Work/A B.jpg' }
  const root = { ...entry, id: '2', path: 'A B.jpg', url: '/api/workspaces/w/files/2/content' }
  const at = workspaceFiles([root, local], 'Work')
  expect(at('a%20b.jpg')).toBe(local)
  expect(at('/A%20B.jpg')).toBe(root)
  expect(at('<../A B.jpg>')).toBe(root)
  expect(at('../../A B.jpg')).toBeUndefined()
  expect(at('https://example.org/A%20B.jpg')).toBeUndefined()
  expect(workspaceFiles([{ ...root, url: 'https://example.org/asset' }], '')('A%20B.jpg')).toBeUndefined()
})
