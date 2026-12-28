import { posix } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { Readable } from 'node:stream'
import { eq } from 'drizzle-orm'
import JSZip from 'jszip'
import { expect, it, vi } from 'vitest'
import { db } from '@/db'
import { exportArtifacts } from '@/db/app-schema'
import { createExportForUser, performExportJob, readExportContentForUser } from '@/server/exports/service'
import * as storage from '@/server/storage/object-store'
import { insertFile, insertFolder, insertMember, insertNote, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

async function setup() {
  const { id: userId } = await insertUser()
  const { id: workspaceId } = await insertWorkspace(userId)
  await insertMember(workspaceId, userId, 'owner')
  const { id: exportId } = await createExportForUser(userId, { workspaceId, scope: 'workspace' })
  const record = () => db.query.exportArtifacts.findFirst({ where: eq(exportArtifacts.id, exportId) })
  return { userId, workspaceId, exportId, record }
}

describeDb('workspace exports', () => {
  setupDbTests()

  it.each(['note', 'folder', 'workspace'] as const)('keeps links to distinct attachments when %s export names collide', async (scope) => {
    const { userId, workspaceId, exportId } = await setup()
    const root = await insertFolder(workspaceId, { name: 'Q1: Plan' })
    const keys: string[] = []
    let id = exportId
    try {
      const note = await insertNote(workspaceId, {
        name: 'Example', parentFolderId: root.id,
        content: '![a](./a*b/asset.png)\n![b](./a|b/asset.png)',
      })
      for (const name of ['a*b', 'a|b']) {
        const folder = await insertFolder(workspaceId, { name, parentFolderId: root.id })
        const file = await insertFile(workspaceId, {
          createdByUserId: userId, name: 'asset.png', path: root.name + '/' + name + '/asset.png', parentFolderId: folder.id,
          storageKey: workspaceId + '/' + folder.id + '/asset.png',
        })
        keys.push(file.storageKey)
        await storage.writeObject('uploads', file.storageKey, name)
      }
      if (scope !== 'workspace') {
        const resourceId = scope === 'folder' ? root.id : note.id
        id = (await createExportForUser(userId, { workspaceId, scope, resourceId })).id
      }
      await performExportJob({ exportId: id })
      const { stream } = await readExportContentForUser(userId, workspaceId, id)
      const zip = await JSZip.loadAsync(await buffer(stream))
      const path = scope === 'workspace' ? 'Q1 Plan/Example.md' : 'Example.md'
      const markdown = await zip.file(path)?.async('string')
      const links = Array.from(markdown?.matchAll(/!\[.\]\((.*)\)/g) ?? [], match => decodeURIComponent(match[1]))
      expect(zip.file('_export-warnings.txt')).toBeNull()
      expect(links).toHaveLength(2)
      const targets = links.map(link => posix.join(posix.dirname(path), link))
      expect(await Promise.all(targets.map(target => zip.file(target)?.async('string')))).toEqual(['a*b', 'a|b'])
    } finally {
      for (const key of keys) await storage.deleteObject('uploads', key)
      const row = await db.query.exportArtifacts.findFirst({ where: eq(exportArtifacts.id, id) })
      if (row?.storageKey) await storage.deleteObject('exports', row.storageKey)
    }
  })

  it('reads attachments one at a time, skipping missing objects and keeping all existing bytes', async () => {
    const { userId, workspaceId, exportId, record } = await setup()
    const keys: string[] = []
    const read = storage.readObject
    let open = 0
    let peak = 0
    const spy = vi.spyOn(storage, 'readObject').mockImplementation(async (bucket, key) => {
      const stream = await read(bucket, key)
      peak = Math.max(peak, ++open)
      stream.once('close', () => { open-- })
      return stream
    })
    try {
      await insertNote(workspaceId, { name: 'Example', content: 'Body' })
      await insertFile(workspaceId, { createdByUserId: userId, name: 'missing.png' })
      for (let i = 0; i < 16; i++) {
        const file = await insertFile(workspaceId, { createdByUserId: userId, name: i + '.png' })
        keys.push(file.storageKey)
        await storage.writeObject('uploads', file.storageKey, 'bytes ' + i)
      }
      await performExportJob({ exportId })
      expect(peak).toBe(1)
      const { stream } = await readExportContentForUser(userId, workspaceId, exportId)
      const zip = await JSZip.loadAsync(await buffer(stream))
      expect(await zip.file('Example.md')?.async('string')).toBe('Body')
      expect(zip.file('missing.png')).toBeNull()
      expect(await zip.file('_export-warnings.txt')?.async('string')).toContain('missing.png')
      for (let i = 0; i < keys.length; i++) {
        expect(await zip.file(i + '.png')?.async('string')).toBe('bytes ' + i)
      }
    } finally {
      spy.mockRestore()
      for (const key of keys) await storage.deleteObject('uploads', key)
      const row = await record()
      if (row?.storageKey) await storage.deleteObject('exports', row.storageKey)
    }
  })

  it('fails the job without publishing a partial ZIP on an attachment stream error', async () => {
    const { userId, workspaceId, exportId, record } = await setup()
    await insertFile(workspaceId, { createdByUserId: userId })
    const file = new Readable({ read() { this.destroy(new Error('Read interrupted')) } })
    const spy = vi.spyOn(storage, 'readObject').mockResolvedValue(file)
    try {
      await expect(performExportJob({ exportId }, { finalAttempt: true })).rejects.toThrow('Read interrupted')
      expect(await record()).toMatchObject({ status: 'failed', storageKey: null })
    } finally {
      spy.mockRestore()
    }
  })
})
