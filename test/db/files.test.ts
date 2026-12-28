import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closeDatabase } from '@/db'
import { resolveFileHrefForNote } from '@/server/files/service'
import {
  id,
  insertFile,
  insertFolder,
  insertMember,
  insertNote,
  insertUser,
  insertWorkspace,
} from './helpers'

const runDbTests = process.env.RUN_DB_TESTS === '1'
const describeDb = runDbTests ? describe : describe.skip

describeDb('file resolution database integration', () => {
  beforeAll(() => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)
    if (!database.endsWith('_test')) {
      throw new Error(`Refusing to run DB tests against non-test database "${database}"`)
    }
  })

  afterAll(async () => {
    await closeDatabase()
  })

  it('uses note-relative, workspace-root, then basename resolution', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('files-resolution') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    const nested = await insertFolder(workspace.id, { name: 'Nested', parentFolderId: folder.id })
    const note = await insertNote(workspace.id, { name: 'Source', parentFolderId: folder.id })
    const relative = await insertFile(workspace.id, {
      name: 'doc.pdf',
      path: 'Folder/doc.pdf',
      parentFolderId: folder.id,
      createdByUserId: owner.id,
    })
    const root = await insertFile(workspace.id, {
      name: 'root.pdf',
      path: 'root.pdf',
      createdByUserId: owner.id,
    })
    const basename = await insertFile(workspace.id, {
      name: 'loose.pdf',
      path: 'Folder/Nested/loose.pdf',
      parentFolderId: nested.id,
      createdByUserId: owner.id,
    })

    await expect(resolveFileHrefForNote(owner.id, workspace.id, note.id, 'doc.pdf')).resolves.toMatchObject({
      id: relative.id,
      resolvedPath: relative.path,
    })
    await expect(resolveFileHrefForNote(owner.id, workspace.id, note.id, 'root.pdf')).resolves.toMatchObject({
      id: root.id,
      resolvedPath: root.path,
    })
    await expect(resolveFileHrefForNote(owner.id, workspace.id, note.id, 'loose.pdf')).resolves.toMatchObject({
      id: basename.id,
      resolvedPath: basename.path,
    })
  })
})
