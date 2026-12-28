import { describe, expect, it } from 'vitest'

import { archivePaths, safePathSegment } from '@/server/exports/paths'
import { archiveLinks } from '@/server/exports/links'
import { renderMarkdownHtml, renderNoteHtml } from '@/server/export-html'

function rewriteExportFileRefs(input: {
  content: string
  files: Parameters<typeof archiveLinks>[0]
  note: { path: string; workspaceFolderPath: string }
}) {
  return archiveLinks(input.files).rewrite(input.note, input.content)
}

describe('export content rewriting', () => {
  it('does not prefix folder exports with the exported root folder', () => {
    const folders = [
      { id: 'root', name: 'Project', parentFolderId: null },
      { id: 'child', name: 'Assets', parentFolderId: 'root' },
    ]

    const path = archivePaths(folders, 'root')
    expect(path('root', 'Page')).toBe('Page')
    expect(path('child', 'Hero')).toBe('Assets/Hero')
  })

  it('rewrites workspace file embeds to relative archive paths', () => {
    expect(rewriteExportFileRefs({
      content: '![[Assets/hero.png]]',
      files: [
        {
          id: 'file_1',
          path: 'Assets/hero.png',
          workspacePath: 'Assets/hero.png',
        },
      ],
      note: {
        path: 'Docs/Page',
        workspaceFolderPath: 'Docs',
      },
    })).toBe('![hero.png](../Assets/hero.png)')
  })

  it('rewrites nested folder export embeds against the archive root', () => {
    expect(rewriteExportFileRefs({
      content: '![[../Assets/hero.png]]',
      files: [
        {
          id: 'file_1',
          path: 'Project/Assets/hero.png',
          workspacePath: 'Parent/Project/Assets/hero.png',
        },
      ],
      note: {
        path: 'Project/Docs/Page',
        workspaceFolderPath: 'Parent/Project/Docs',
      },
    })).toBe('![hero.png](../Assets/hero.png)')
  })

  it('rewrites Markdown image hrefs and encodes spaces', () => {
    expect(rewriteExportFileRefs({
      content: '![Hero](Images/hero one.png)',
      files: [
        {
          id: 'file_1',
          path: 'Images/hero one.png',
          workspacePath: 'Images/hero one.png',
        },
      ],
      note: {
        path: 'Page',
        workspaceFolderPath: '',
      },
    })).toBe('![Hero](Images/hero%20one.png)')
  })

  it('leaves unresolved and external links unchanged', () => {
    expect(rewriteExportFileRefs({
      content: '![[missing.png]] ![Remote](https://example.com/hero.png)',
      files: [
        {
          id: 'file_1',
          path: 'Images/hero.png',
          workspacePath: 'Images/hero.png',
        },
      ],
      note: {
        path: 'Page',
        workspaceFolderPath: '',
      },
    })).toBe('![[missing.png]] ![Remote](https://example.com/hero.png)')
  })

  it('selects only files referenced by a single-note export', () => {
    const links = archiveLinks([
      { id: 'file_1', path: 'Assets/hero.png', workspacePath: 'Assets/hero.png' },
      { id: 'file_2', path: 'Assets/unused.png', workspacePath: 'Assets/unused.png' },
    ])
    links.rewrite({ path: 'Page.md', workspaceFolderPath: 'Docs' }, '![[../Assets/hero.png]]')
    expect([...links.referenced]).toEqual(['file_1'])
  })

  it('keeps archive paths unique across folder and file names within the byte limit', () => {
    const path = archivePaths([{ id: 'f', name: 'A:B', parentFolderId: null }])
    expect(path('f', 'A')).toBe('A B/A')
    expect(path(null, 'a?b')).toBe('a b (2)')
    const name = '字'.repeat(80) + '.png'
    const first = path('f', name)
    const second = path('f', name)
    expect(first).not.toBe(second)
    expect(second.endsWith(' (2).png')).toBe(true)
    expect(Buffer.byteLength(second.slice(4))).toBeLessThanOrEqual(180)
  })

  it('sanitizes executable HTML from Markdown exports', () => {
    const html = renderMarkdownHtml([
      '<script>alert(1)</script>',
      '<img src="x" onerror="alert(2)">',
      '[bad](javascript:alert(3))',
      '[ok](https://example.com)',
    ].join('\n\n'))

    expect(html).not.toContain('<script')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('<img src="x" />')
    expect(html).toContain('<a>bad</a>')
    expect(html).toContain('<a href="https://example.com">ok</a>')
  })

  it('adds a restrictive CSP to full HTML exports', () => {
    const html = renderNoteHtml('Unsafe <name>', '# Hello')

    expect(html).toContain("script-src 'none'")
    expect(html).toContain("object-src 'none'")
    expect(html).toContain('<title>Unsafe &lt;name&gt;</title>')
  })

  it('caps long export path segments before writing zip files', () => {
    const segment = safePathSegment('a'.repeat(400))

    expect(Buffer.byteLength(segment, 'utf8')).toBeLessThanOrEqual(180)
  })

  it('preserves extensions when truncating export path segments', () => {
    const segment = safePathSegment(`${'report '.repeat(80)}.pdf`)

    expect(Buffer.byteLength(segment, 'utf8')).toBeLessThanOrEqual(180)
    expect(segment.endsWith('.pdf')).toBe(true)
  })
})

it('preserves original link formatting and ignores code when rewriting export attachments', () => {
  const files = [{ id: 'f', path: 'Files/hero.png', workspacePath: 'hero.png' }]
  const content = '[![A](hero.png "Title")](hero.png)\n\n`![[hero.png]]`\n\n![B](<hero.png>#bad)'
  expect(rewriteExportFileRefs({
    content, files, note: { path: 'Page', workspaceFolderPath: '' },
  })).toBe('[![A](Files/hero.png "Title")](Files/hero.png)\n\n`![[hero.png]]`\n\n![B](<hero.png>#bad)')
})
