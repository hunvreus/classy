import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'

import { db } from '@/db'
import { files, folders, notes, visits } from '@/db/app-schema'
import { hardDeleteFolderTree } from '@/server/workspace/entry'
import { cleanupDeletedWorkspaceContent } from '@/server/workspace/cleanup'
import { pathForStorageKey } from '@/server/files/storage'
import {
  id,
  insertFile,
  insertFolder,
  insertNote,
  insertUser,
  insertWorkspace,
} from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

const cleanupPrefixes = new Set<string>()
const now = '2000-02-01T00:00:00.000Z'
const expired = '1999-12-31T00:00:00.000Z'
const retained = '2000-01-15T00:00:00.000Z'

describeDb('deleted workspace content cleanup', () => {
  setupDbTests()

  it('treats an explicitly empty workspace list as an empty cleanup scope', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const note = await insertNote(workspace.id, { deletedAt: expired })
    const result = await cleanupDeletedWorkspaceContent({ now, workspaceIds: [] })
    expect(result.notesDeleted).toBe(0)
    expect(await db.query.notes.findFirst({ where: eq(notes.id, note.id) })).toBeDefined()
  })

  afterEach(async () => {
    await Promise.all(
      [...cleanupPrefixes].map((prefix) =>
        rm(pathForStorageKey(prefix), { recursive: true, force: true }),
      ),
    )
    cleanupPrefixes.clear()
  })

  it('leaves a folder intact if it was restored after the cleanup scan', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    const folder = await insertFolder(workspace.id)
    const note = await insertNote(workspace.id, { parentFolderId: folder.id })
    expect(await hardDeleteFolderTree(workspace.id, folder.id, expired)).toBe(false)
    expect(await db.query.notes.findFirst({ where: eq(notes.id, note.id) })).toBeDefined()
    await db.update(folders).set({ deletedAt: retained }).where(eq(folders.id, folder.id))
    expect(await hardDeleteFolderTree(workspace.id, folder.id, expired)).toBe(false)
    expect(await db.query.folders.findFirst({ where: eq(folders.id, folder.id) })).toBeDefined()
  })

  it('purges trashed notes and files after the retention window', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('cleanup-trash') })
    cleanupPrefixes.add(workspace.id)
    const oldNote = await insertNote(workspace.id, { deletedAt: expired, deletedBy: owner.id })
    const newNote = await insertNote(workspace.id, { deletedAt: retained, deletedBy: owner.id })
    const oldFile = await insertFile(workspace.id, {
      deletedAt: expired,
      name: 'old.png',
      path: 'old.png',
      state: 'deleted',
      storageKey: `${workspace.id}/old.png`,
    })
    const newFile = await insertFile(workspace.id, {
      deletedAt: retained,
      name: 'new.png',
      path: 'new.png',
      state: 'deleted',
      storageKey: `${workspace.id}/new.png`,
    })
    await db.insert(visits).values({
      id: id('visit'),
      resourceId: oldNote.id,
      resourceType: 'note',
      userId: owner.id,
      visitedAt: expired,
      workspaceId: workspace.id,
    })
    await writeStorageFile(oldFile.storageKey, 'old')
    await writeStorageFile(newFile.storageKey, 'new')

    const result = await cleanupDeletedWorkspaceContent({ now, workspaceIds: [workspace.id] })
    expect(result).toMatchObject({
      filesDeleted: 1,
      foldersDeleted: 0,
      lockAcquired: true,
      notesDeleted: 1,
    })

    await expect(db.query.notes.findFirst({ where: eq(notes.id, oldNote.id) })).resolves.toBeUndefined()
    await expect(db.query.notes.findFirst({ where: eq(notes.id, newNote.id) })).resolves.toMatchObject({ id: newNote.id })
    await expect(db.query.files.findFirst({ where: eq(files.id, oldFile.id) })).resolves.toBeUndefined()
    await expect(db.query.files.findFirst({ where: eq(files.id, newFile.id) })).resolves.toMatchObject({ id: newFile.id })
    await expect(db.query.visits.findFirst({ where: eq(visits.resourceId, oldNote.id) })).resolves.toBeUndefined()
    await expect(readStorageFile(oldFile.storageKey)).rejects.toThrow()
    await expect(readStorageFile(newFile.storageKey)).resolves.toBe('new')
  })

  it('purges expired trashed folder trees with descendant objects and visits', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('cleanup-folder-trash') })
    cleanupPrefixes.add(workspace.id)
    const folder = await insertFolder(workspace.id, { deletedAt: expired, deletedBy: owner.id })
    const child = await insertFolder(workspace.id, {
      deletedAt: expired,
      deletedBy: owner.id,
      parentFolderId: folder.id,
    })
    const note = await insertNote(workspace.id, {
      deletedAt: expired,
      deletedBy: owner.id,
      parentFolderId: child.id,
    })
    const file = await insertFile(workspace.id, {
      deletedAt: expired,
      name: 'nested.png',
      parentFolderId: child.id,
      path: 'Folder/nested.png',
      state: 'deleted',
      storageKey: `${workspace.id}/Folder/nested.png`,
    })
    await db.insert(visits).values([
      {
        id: id('visit'),
        resourceId: folder.id,
        resourceType: 'folder',
        userId: owner.id,
        visitedAt: expired,
        workspaceId: workspace.id,
      },
      {
        id: id('visit'),
        resourceId: note.id,
        resourceType: 'note',
        userId: owner.id,
        visitedAt: expired,
        workspaceId: workspace.id,
      },
    ])
    await writeStorageFile(file.storageKey, 'nested')

    const result = await cleanupDeletedWorkspaceContent({ now, workspaceIds: [workspace.id] })
    expect(result).toMatchObject({
      foldersDeleted: 1,
      lockAcquired: true,
    })

    await expect(db.query.folders.findFirst({ where: eq(folders.id, folder.id) })).resolves.toBeUndefined()
    await expect(db.query.folders.findFirst({ where: eq(folders.id, child.id) })).resolves.toBeUndefined()
    await expect(db.query.notes.findFirst({ where: eq(notes.id, note.id) })).resolves.toBeUndefined()
    await expect(db.query.files.findFirst({ where: eq(files.id, file.id) })).resolves.toBeUndefined()
    await expect(db.query.visits.findFirst({ where: eq(visits.resourceId, folder.id) })).resolves.toBeUndefined()
    await expect(db.query.visits.findFirst({ where: eq(visits.resourceId, note.id) })).resolves.toBeUndefined()
    await expect(readStorageFile(file.storageKey)).rejects.toThrow()
  })
})

async function writeStorageFile(key: string, content: string) {
  const path = pathForStorageKey(key)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function readStorageFile(key: string) {
  return readFile(pathForStorageKey(key), 'utf8')
}
