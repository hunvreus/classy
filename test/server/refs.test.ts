import { describe, expect, it } from 'vitest'

import { parseRefs } from '@/server/refs/parse'
import { applyReplacements } from '@/server/refs/rewrite'
import { formatHref } from '@/server/refs/service'
import { createWorkspaceResolveGraph, resolveWorkspaceHref, sourceFolderPathFor } from '@/server/workspace/resolve'

it('keeps raw leading pipes in a note path and later pipes in ordinary aliases', () => {
  const path = 'Folder/| | | --- | --- | Data'
  const source = `# [[${path}#Heading|Report]] and [[Other|First | Second]]`
  const [raw, other] = parseRefs(source)
  expect(raw).toMatchObject({ rawHref: path, wiki: { alias: 'Report', fragment: '#Heading' } })
  expect(source.slice(raw.anchorStart, raw.anchorEnd)).toBe(path)
  expect(other).toMatchObject({ rawHref: 'Other', wiki: { alias: 'First | Second' } })
})

function resolveRefs(input: {
  content: string
  parentFolderId: string | null
  targets: Partial<Parameters<typeof createWorkspaceResolveGraph>[0]>
}) {
  const graph = createWorkspaceResolveGraph({ files: [], folders: [], notes: [], ...input.targets })
  const folder = sourceFolderPathFor(input, graph)
  return parseRefs(input.content).map(ref => ({ ...ref, ...resolveWorkspaceHref(folder, ref.rawHref, graph) }))
}

function moveFile({ content, ...move }: {
  content: string
  newPath: string
  oldPath: string
  sourceFolderPath: string
}) {
  const graphFor = (path: string) => createWorkspaceResolveGraph({ files: [{ id: 'file', path }], folders: [], notes: [] })
  const before = graphFor(move.oldPath)
  const after = graphFor(move.newPath)
  return applyReplacements(content, parseRefs(content).flatMap(ref => {
    const { targetId } = resolveWorkspaceHref(move.sourceFolderPath, ref.rawHref, before)
    if (!targetId) return []
    const newText = formatHref(ref.syntax, 'relative', move.sourceFolderPath, move.newPath, after)
    return newText ? [{ from: ref.anchorStart, to: ref.anchorEnd, newText }] : []
  }))
}

describe('moveFile', () => {
  it('rewrites Markdown image and link hrefs that resolve to the moved file', () => {
    const content = [
      '![Hero](assets/Hero Image.png)',
      '[Download](assets/Hero Image.png)',
      '[External](https://example.com/assets/Hero%20Image.png)',
    ].join('\n')

    expect(
      moveFile({
        content,
        oldPath: 'notes/assets/Hero Image.png',
        newPath: 'shared/Hero Image.png',
        sourceFolderPath: 'notes',
      }),
    ).toBe([
      '![Hero](../shared/Hero%20Image.png)',
      '[Download](../shared/Hero%20Image.png)',
      '[External](https://example.com/assets/Hero%20Image.png)',
    ].join('\n'))
  })

  it('rewrites wikilink links and embeds without URL encoding spaces', () => {
    const content = [
      '![[assets/Hero Image.png]]',
      '[[assets/Hero Image.png]]',
      '[[Other Note]]',
    ].join('\n')

    expect(
      moveFile({
        content,
        oldPath: 'notes/assets/Hero Image.png',
        newPath: 'shared/Hero Image.png',
        sourceFolderPath: 'notes',
      }),
    ).toBe([
      '![[../shared/Hero Image.png]]',
      '[[../shared/Hero Image.png]]',
      '[[Other Note]]',
    ].join('\n'))
  })

  it('ignores hrefs that do not resolve inside the workspace', () => {
    const content = '[Escape](../secret.png)'

    expect(
      moveFile({
        content,
        oldPath: 'secret.png',
        newPath: 'files/secret.png',
        sourceFolderPath: '',
      }),
    ).toBe(content)
  })
})

describe('resolveRefs', () => {
  it('resolves configured absolute refs from the workspace root', () => {
    const [noteRef, fileRef] = resolveRefs({
      content: [
        '[[Root/Target]]',
        '![[Root/assets/Hero.png]]',
      ].join('\n'),
      parentFolderId: 'root',
      targets: {
        files: [{ id: 'file', path: 'Root/assets/Hero.png' }],
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
        notes: [
          { id: 'source', name: 'Source', parentFolderId: 'root' },
          { id: 'target', name: 'Target', parentFolderId: 'root' },
        ],
      },
    })

    expect(noteRef).toMatchObject({
      targetType: 'note',
      targetId: 'target',
      resolvedPath: 'Root/Target',
    })
    expect(fileRef).toMatchObject({
      targetType: 'file',
      targetId: 'file',
      resolvedPath: 'Root/assets/Hero.png',
    })
  })

  it('resolves wikilinks with readable and percent-encoded commas', () => {
    const refs = resolveRefs({
      content: [
        '[[Root/Give your agents a cursor, not an API]]',
        '[[Root/Give your agents a cursor%2C not an API]]',
      ].join('\n'),
      parentFolderId: 'root',
      targets: {
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
        notes: [
          { id: 'source', name: 'Source', parentFolderId: 'root' },
          { id: 'target', name: 'Give your agents a cursor, not an API', parentFolderId: 'root' },
        ],
      },
    })

    expect(refs).toHaveLength(2)
    expect(refs.every((ref) => ref.targetId === 'target')).toBe(true)
    expect(refs.every((ref) => ref.resolvedPath === 'Root/Give your agents a cursor, not an API')).toBe(true)
  })

  it('resolves configured relative refs from the source folder', () => {
    const [ref] = resolveRefs({
      content: '[[Target]]',
      parentFolderId: 'root',
      targets: {
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
        notes: [
          { id: 'source', name: 'Source', parentFolderId: 'root' },
          { id: 'target', name: 'Target', parentFolderId: 'root' },
        ],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'note',
      targetId: 'target',
      resolvedPath: 'Root/Target',
    })
  })

  it('resolves leading-slash refs from the workspace root in any link mode', () => {
    const [ref] = resolveRefs({
      content: '[[/Root/Target.pdf]]',
      parentFolderId: 'root',
      targets: {
        files: [{ id: 'file', path: 'Root/Target.pdf' }],
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'file',
      targetId: 'file',
      resolvedPath: 'Root/Target.pdf',
    })
  })

  it('falls back to workspace-root resolution for absolute-looking refs in relative mode', () => {
    const [ref] = resolveRefs({
      content: '[[Root/assets/doc.pdf]]',
      parentFolderId: 'root',
      targets: {
        files: [{ id: 'file', path: 'Root/assets/doc.pdf' }],
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'file',
      targetId: 'file',
      resolvedPath: 'Root/assets/doc.pdf',
    })
  })

  it('uses the note-relative match before workspace-root fallback', () => {
    const [ref] = resolveRefs({
      content: '[[Target.pdf]]',
      parentFolderId: 'root',
      targets: {
        files: [
          { id: 'relative-file', path: 'Root/Target.pdf' },
          { id: 'root-file', path: 'Target.pdf' },
        ],
        folders: [{ id: 'root', name: 'Root', parentFolderId: null }],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'file',
      targetId: 'relative-file',
      resolvedPath: 'Root/Target.pdf',
    })
  })

  it('does not parse wikilinks across newlines', () => {
    const refs = resolveRefs({
      content: [
        '[[',
        '',
        '```md',
        '# Example',
        '```',
        ']]',
      ].join('\n'),
      parentFolderId: null,
      targets: {},
    })

    expect(refs).toEqual([])
  })

  it('resolves unique shortest hrefs by basename', () => {
    const [ref] = resolveRefs({
      content: '[[Target]]',
      parentFolderId: null,
      targets: {
        notes: [
          { id: 'source', name: 'Source', parentFolderId: null },
          { id: 'target', name: 'Target', parentFolderId: 'folder' },
        ],
        folders: [{ id: 'folder', name: 'Notes', parentFolderId: null }],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'note',
      targetId: 'target',
      resolvedPath: 'Notes/Target',
    })
  })

  it('uses a deterministic basename fallback when more than one target has that basename', () => {
    const [ref] = resolveRefs({
      content: '[[Target]]',
      parentFolderId: null,
      targets: {
        notes: [
          { id: 'source', name: 'Source', parentFolderId: null },
          { id: 'target-a', name: 'Target', parentFolderId: 'folder-a' },
          { id: 'target-b', name: 'Target', parentFolderId: 'folder-b' },
        ],
        folders: [
          { id: 'folder-a', name: 'A', parentFolderId: null },
          { id: 'folder-b', name: 'B', parentFolderId: null },
        ],
      },
    })

    expect(ref).toMatchObject({
      targetType: 'note',
      targetId: 'target-a',
      resolvedPath: 'A/Target',
    })
  })
})

describe('lossless href replacement', () => {
  const move = (content: string, oldPath = 'a.png', newPath = 'b.png') =>
    moveFile({ content, oldPath, newPath, sourceFolderPath: '' })

  it('targets the actual destination, preserving duplicate labels, titles, angle brackets, and fragments', () => {
    expect(move('[a.png](a.png) ![a.png](<a.png> "a.png") [A](a.png#section)'))
      .toBe('[a.png](b.png) ![a.png](<b.png> "a.png") [A](b.png#section)')
  })

  it('ignores metadata, examples, comments and escaped links', () => {
    const literal = [
      '---', 'title: "[[a.png]]"', '---', '', '`[a](a.png)`', '', '    [[a.png]]', '',
      '```md', '![a](a.png) [[a.png]]', '```', '<!-- [[a.png]] -->', '\\[[a.png]] \\[a](a.png)', '',
    ].join('\r\n')
    expect(move(literal + '[[a.png|Caption]]')).toBe(literal + '[[b.png|Caption]]')
  })

  it('rewrites nested and reference-style destinations without touching their labels', () => {
    expect(move('[![Image](a.png)](a.png)\n\n[asset]: a.png "title"\n\n![img][asset]'))
      .toBe('[![Image](b.png)](b.png)\n\n[asset]: b.png "title"\n\n![img][asset]')
    expect(move('![x](pic(1).png)', 'pic(1).png', 'a(b.png')).toBe('![x](a%28b.png)')
  })

  it('keeps literal hash and percent characters in filenames separate from a heading anchor', () => {
    expect(move('[[a.png#top|Alias]]', 'a.png', 'b#50%.png')).toBe('[[b%2350%25.png#top|Alias]]')
  })
})

it('resolves encoded shortest links to files outside the source folder', () => {
  const refs = resolveRefs({
    content: '[Cover](My%20Cover.png) ![[My Cover.png]]',
    parentFolderId: null,
    targets: { files: [{ id: 'photo', path: 'Media/My Cover.png' }] },
  })
  expect(refs.map(ref => ref.targetId)).toEqual(['photo', 'photo'])
})
