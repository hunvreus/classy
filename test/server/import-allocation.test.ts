import { describe, expect, it } from 'vitest'

import { buildImportAllocation, importTargetPaths } from '@/server/imports/allocation'
import type { ObsidianImportPlan } from '@/server/imports/obsidian'

describe('import destination allocation', () => {
  it('allocates one note and one file without listing their siblings', async () => {
    const noScan = async () => { throw new Error('Unexpected directory scan') }
    const allocation = await buildImportAllocation({
      destination: { id: null, path: '' },
      entryNames: noScan,
      fileNames: noScan,
      singleName: async (kind, _parentId, name) => kind === 'file' ? 'photo 1.png' : name + ' 1',
      plan: importPlan({ attachments: [attachment('photo.png')], notes: [note('Report.md')] }),
    })
    expect(allocation.notes[0].path).toBe('Report 1')
    expect(allocation.attachments[0].path).toBe('photo 1.png')
  })

  it('renames folders, notes, and files that collide with destination siblings', async () => {
    const plan = importPlan({
      attachments: [attachment('photo.png')],
      notes: [note('Readme.md'), note('Project/Overview.md')],
    })
    const allocation = await buildImportAllocation({
      destination: { id: 'destination', path: 'Research' },
      entryNames: async (parentId) => parentId === 'destination' ? ['Project', 'Readme'] : [],
      fileNames: async (parentId) => parentId === 'destination' ? ['photo.png'] : [],
      plan,
    })

    expect(allocation.folders.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: 'Project 1', path: 'Research/Project 1' },
    ])
    expect(allocation.notes.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: 'Readme 1', path: 'Research/Readme 1' },
      { name: 'Overview', path: 'Research/Project 1/Overview' },
    ])
    expect(allocation.attachments.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: 'photo 1.png', path: 'Research/photo 1.png' },
    ])
  })

  it('reserves space for the suffix and extension even at the filename byte limit', async () => {
    const stem = '月'.repeat(60)
    const allocation = await buildImportAllocation({
      destination: { id: null, path: '' },
      entryNames: async () => [],
      fileNames: async () => [],
      plan: importPlan({ attachments: [attachment(stem + 'a.png'), attachment(stem + 'b.png')] }),
    })
    const [first, second] = allocation.attachments
    expect(second.name).toMatch(/ 1\.png$/)
    for (const item of [first, second]) expect(Buffer.byteLength(item.name)).toBeLessThanOrEqual(180)
  })

  it('reserves allocated names within the same archive', async () => {
    const allocation = await buildImportAllocation({
      destination: { id: null, path: '' },
      entryNames: async () => [],
      fileNames: async () => [],
      plan: importPlan({ notes: [note('Readme.md'), note('Readme.markdown')] }),
    })

    expect(allocation.notes.map(({ name }) => name)).toEqual(['Readme', 'Readme 1'])
    expect(importTargetPaths(allocation).get('readme.markdown')).toBe('Readme 1')
  })
})

function importPlan(input: Partial<ObsidianImportPlan>): ObsidianImportPlan {
  return {
    attachments: [],
    linksRewritten: 0,
    notes: [],
    warnings: [],
    ...input,
  }
}

function note(path: string) {
  const extension = path.slice(path.lastIndexOf('.'))
  const filename = path.split('/').at(-1) ?? path
  return {
    content: `# ${filename}`,
    name: filename.slice(0, -extension.length),
    normalizedPath: path.toLocaleLowerCase(),
    parentPath: path.includes('/') ? path.slice(0, path.lastIndexOf('/')).toLocaleLowerCase() : '',
    path,
  }
}

function attachment(path: string) {
  const filename = path.split('/').at(-1) ?? path
  return {
    bytes: Buffer.from('file'),
    mimeType: 'image/png',
    name: filename,
    normalizedPath: path.toLocaleLowerCase(),
    parentPath: path.includes('/') ? path.slice(0, path.lastIndexOf('/')).toLocaleLowerCase() : '',
    path,
  }
}
