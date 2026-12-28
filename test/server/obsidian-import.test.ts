import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import { buildObsidianImportPlan, rewriteObsidianImportLinks } from '@/server/imports/obsidian'

async function zipOf(entries: Record<string, string | Uint8Array>) {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(entries)) {
    zip.file(path, content)
  }
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }))
}

describe('Obsidian import parser', () => {
  it('imports markdown files and supported attachments', async () => {
    const zip = await zipOf({
      'Index.md': 'Hello [[Folder/Target]] and ![[image.png]]',
      'Folder/Target.md': '# Target',
      'image.png': new Uint8Array([1, 2, 3]),
      '.obsidian/workspace.json': '{}',
    })

    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: true,
      rootPath: 'Imported from Obsidian',
    })

    expect(plan.notes).toHaveLength(2)
    expect(plan.attachments).toHaveLength(1)
    expect(plan.notes[0]?.content).toContain('[[Imported from Obsidian/Folder/Target]]')
    expect(plan.notes[0]?.content).toContain('![[Imported from Obsidian/image.png]]')
    expect(plan.linksRewritten).toBe(2)
  })

  it('leaves ambiguous title links unchanged and reports them', async () => {
    const zip = await zipOf({
      'A/Target.md': 'A',
      'B/Target.md': 'B',
      'Index.md': '[[Target]]',
    })

    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: true,
      rootPath: 'Imported from Obsidian',
    })

    const index = plan.notes.find((note) => note.name === 'Index')
    expect(index?.content).toBe('[[Target]]')
    expect(plan.warnings.some((warning) => warning.message.includes('Ambiguous wikilink'))).toBe(true)
  })

  it('skips unsupported attachments', async () => {
    const zip = await zipOf({
      'Index.md': 'x',
      'binary.exe': new Uint8Array([1, 2, 3]),
    })

    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: false,
    })

    expect(plan.attachments).toHaveLength(0)
    expect(plan.warnings).toEqual([
      { path: 'binary.exe', code: 'unsupported_type', message: 'Unsupported attachment type skipped' },
    ])
  })

  it('recognizes common Markdown filename extensions as notes', async () => {
    const zip = await zipOf(Object.fromEntries(
      ['md', 'markdown', 'mdown', 'mkdn', 'mkd', 'mdwn'].map((extension) => [`Note.${extension}`, extension]),
    ))

    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: false,
    })

    expect(plan.notes).toHaveLength(6)
    expect(plan.attachments).toHaveLength(0)
  })

  it('rewrites links to notes using alternate Markdown extensions', async () => {
    const zip = await zipOf({
      'Index.md': 'See [[Target]]',
      'Target.markdown': '# Target',
    })

    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: true,
      rootPath: 'Research',
    })

    expect(plan.notes.find((note) => note.name === 'Index')?.content).toBe('See [[Research/Target]]')
  })

  it('rewrites links through allocated destination paths', async () => {
    const zip = await zipOf({
      'Folder/Index.md': 'See [[Target]] and ![[photo.png]]',
      'Folder/Target.md': '# Target',
      'Folder/photo.png': new Uint8Array([1, 2, 3]),
    })
    const parsed = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: false,
    })
    const plan = rewriteObsidianImportLinks(parsed, new Map([
      ['folder/target.md', 'Folder 1/Target 1'],
      ['folder/photo.png', 'Folder 1/photo 1.png'],
    ]))

    expect(plan.notes.find((entry) => entry.name === 'Index')?.content)
      .toBe('See [[Folder 1/Target 1]] and ![[Folder 1/photo 1.png]]')
  })

  it('skips normalized duplicate archive paths', async () => {
    const zip = await zipOf({
      'Folder\\Note.md': 'first',
      'folder/note.md': 'second',
    })
    const plan = await buildObsidianImportPlan(zip, {
      includeAttachments: true,
      rewriteLinks: false,
    })

    expect(plan.notes).toHaveLength(1)
    expect(plan.warnings).toContainEqual({
      code: 'duplicate_path', message: 'Duplicate normalized path skipped',
      path: 'folder/note.md',
    })
  })
})

it('preserves aliases, fragments and titles and does not rewrite documentation examples in imports', async () => {
  const zip = await zipOf({
    'Index.md': '[[Target#Top|See]] ![[hero.png|Caption]] [Link](Target.md#Top "Title")\n\n`[[Target]]`\n\n```\n[[Other]]\n```',
    'Target.md': '# Top',
    'hero.png': new Uint8Array([1, 2]),
  })
  const plan = await buildObsidianImportPlan(zip, { includeAttachments: true, rewriteLinks: true, rootPath: 'Library' })
  expect(plan.notes.find(note => note.name === 'Index')?.content).toBe(
    '[[Library/Target#Top|See]] ![[Library/hero.png|Caption]] [Link](Library/Target#Top "Title")\n\n`[[Target]]`\n\n```\n[[Other]]\n```',
  )
  expect(plan.linksRewritten).toBe(3)
  expect(plan.warnings).toEqual([])
})

it('keeps an encoded local link pointing at its sibling when names overlap at the root', async () => {
  const zip = await zipOf({
    'Folder/Index.md': '[Go](My%20Note.md#Details) ![](../Picture%20%231.png) [[My Note]] [Bad](%20%oops)',
    'Folder/My Note.md': 'local', 'My Note.md': 'root', 'Picture #1.png': new Uint8Array([1]),
  })
  const plan = await buildObsidianImportPlan(zip, { includeAttachments: true, rewriteLinks: true, rootPath: 'Library' })
  expect(plan.notes.find(note => note.name === 'Index')?.content).toBe(
    '[Go](Library/Folder/My%20Note#Details) ![](Library/Picture%20%231.png) [[Library/Folder/My Note]] [Bad](%20%oops)',
  )
})
