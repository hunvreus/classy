import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'

import { db, closeDatabase } from '@/db'
import { files, folders, notes, noteStates, noteVersions } from '@/db/app-schema'
import { pathForStorageKey } from '@/server/files/storage'
import {
  deleteFileForUser,
  moveFileForUser,
  renameFileForUser,
  restoreFileForUser,
} from '@/server/files/service'
import { ApiError } from '@/server/api-error'
import {
  createFolderForUser,
  deleteFolderForUser,
  moveFolderForUser,
  permanentlyDeleteFolderForUser,
  renameFolderForUser,
  restoreFolderForUser,
} from '@/server/workspace/folder'
import {
  createNoteForUser,
  deleteNoteForUser,
  duplicateNoteForUser,
  moveNoteForUser,
  restoreNoteForUser,
  updateNoteContentForUser,
} from '@/server/workspace/note'
import { listTrashForUser } from '@/server/workspace/trash'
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

function expectApiError(error: unknown, status: number) {
  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).status).toBe(status)
}

async function createStoredFile(storageKey: string) {
  const path = pathForStorageKey(storageKey)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
}

function expectPngFilePath(row: { name: string; path: string }, parentPath: string | null) {
  expect(row.name).toMatch(/\.png$/)
  expect(row.name).not.toMatch(/\.png \d+$/)
  expect(row.path).toBe(parentPath ? `${parentPath}/${row.name}` : row.name)
}

describeDb('workspace resource database contracts', () => {
  beforeAll(() => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)
    if (!database.endsWith('_test')) {
      throw new Error(`Refusing to run DB tests against non-test database "${database}"`)
    }
  })

  afterAll(async () => {
    await closeDatabase()
  })

  it('serializes opposite concurrent moves without creating a folder cycle', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const a = await insertFolder(workspace.id, { name: 'A' })
    const b = await insertFolder(workspace.id, { name: 'B' })
    const results = await Promise.allSettled([
      moveFolderForUser(owner.id, a.id, b.id, workspace.id),
      moveFolderForUser(owner.id, b.id, a.id, workspace.id),
    ])
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1)
    const entries = await db.query.folders.findMany({ where: eq(folders.workspaceId, workspace.id) })
    expect(entries.filter(row => row.parentFolderId === null)).toHaveLength(1)
  })

  it('creates root resources with sibling-safe names and note snapshots', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-create') })
    await insertMember(workspace.id, owner.id, 'owner')

    const folder1 = await createFolderForUser(owner.id, null, workspace.id)
    const folder2 = await createFolderForUser(owner.id, null, workspace.id)
    const note1 = await createNoteForUser(owner.id, null, workspace.id)
    const note2 = await createNoteForUser(owner.id, null, workspace.id)

    expect(folder1).toMatchObject({ name: 'Untitled Folder', parentFolderId: null })
    expect(folder2).toMatchObject({ name: 'Untitled Folder 1', parentFolderId: null })
    expect(note1).toMatchObject({ name: 'Untitled', parentFolderId: null })
    expect(note2).toMatchObject({ name: 'Untitled 1', parentFolderId: null })

    const checkpoint = await db.query.noteStates.findFirst({ where: eq(noteStates.noteId, note1.id) })
    expect(checkpoint?.ydoc.byteLength).toBeGreaterThan(0)
    const versions = await db.query.noteVersions.findMany({
      where: eq(noteVersions.noteId, note1.id),
      orderBy: (table, { asc }) => [asc(table.number)],
    })
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({
      number: 1,
      name: 'Untitled',
      trigger: 'create',
    })
  })

  it('derives, duplicates, and moves notes without sibling name collisions', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-notes') })
    await insertMember(workspace.id, owner.id, 'owner')
    const sourceFolder = await insertFolder(workspace.id, { name: 'Source' })
    const targetFolder = await insertFolder(workspace.id, { name: 'Target' })
    const note = await insertNote(workspace.id, {
      name: 'Draft',
      content: '# Draft',
      parentFolderId: sourceFolder.id,
    })
    await insertNote(workspace.id, { name: 'Published', parentFolderId: sourceFolder.id })
    await insertNote(workspace.id, { name: 'Published', parentFolderId: targetFolder.id })

    const renamed = await updateNoteContentForUser(owner.id, note.id, '# Published\n\nBody', workspace.id)
    const copy = await duplicateNoteForUser(owner.id, renamed.id, workspace.id)
    const moved = await moveNoteForUser(owner.id, renamed.id, targetFolder.id, workspace.id)

    expect(renamed).toMatchObject({ name: 'Published 1', parentFolderId: sourceFolder.id })
    expect(copy).toMatchObject({ name: 'Published 1 1', parentFolderId: sourceFolder.id })
    expect(moved).toMatchObject({ name: 'Published 1', parentFolderId: targetFolder.id })

    const duplicateVersion = await db.query.noteVersions.findFirst({
      where: eq(noteVersions.noteId, copy.id),
    })
    expect(duplicateVersion).toMatchObject({
      name: 'Published 1 1',
      trigger: 'duplicate',
    })
  })

  it('renames and moves folders while rejecting descendant moves', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-folders') })
    await insertMember(workspace.id, owner.id, 'owner')
    const root = await insertFolder(workspace.id, { name: 'Root' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: root.id })
    const destination = await insertFolder(workspace.id, { name: 'Destination' })
    await insertFolder(workspace.id, { name: 'Project', parentFolderId: destination.id })

    const renamed = await renameFolderForUser(owner.id, root.id, 'Project', workspace.id)
    await expect(moveFolderForUser(owner.id, renamed.id, child.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 400)
      return true
    })
    const moved = await moveFolderForUser(owner.id, renamed.id, destination.id, workspace.id)

    expect(renamed).toMatchObject({ name: 'Project', parentFolderId: null })
    expect(moved).toMatchObject({ name: 'Project 1', parentFolderId: destination.id })
  })

  it('keeps nested attachment paths correct on rename, move and restore with a name collision', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const root = await insertFolder(workspace.id, { name: 'Original' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: root.id })
    const destination = await insertFolder(workspace.id, { name: 'Dest' })
    const file = await insertFile(workspace.id, { name: 'a.png', parentFolderId: child.id, path: 'Original/Child/a.png' })
    const current = () => db.query.files.findFirst({ where: eq(files.id, file.id) })
    await renameFolderForUser(owner.id, root.id, 'Updated', workspace.id)
    expect(await current()).toMatchObject({ path: 'Updated/Child/a.png', storageKey: file.storageKey })
    await moveFolderForUser(owner.id, root.id, destination.id, workspace.id)
    expect(await current()).toMatchObject({ path: 'Dest/Updated/Child/a.png' })
    await deleteFolderForUser(owner.id, root.id, workspace.id)
    await insertFolder(workspace.id, { name: 'Updated', parentFolderId: destination.id })
    const restored = await restoreFolderForUser(owner.id, root.id, workspace.id)
    expect(restored.name).not.toBe('Updated')
    expect(await current()).toMatchObject({ path: 'Dest/' + restored.name + '/Child/a.png', storageKey: file.storageKey })
  })

  it('restores only items trashed together with their parent folder', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const root = await insertFolder(workspace.id)
    const earlier = { parentFolderId: root.id, deletedAt: '2025-01-01T00:00:00.000Z' }
    const old = await insertNote(workspace.id, { ...earlier, name: 'Plan' })
    const oldChild = await insertFolder(workspace.id, { ...earlier, name: 'Other' })
    const oldFile = await insertFile(workspace.id, { ...earlier, state: 'deleted' })
    const active = await insertNote(workspace.id, { name: 'Plan', parentFolderId: root.id })
    await deleteFolderForUser(owner.id, root.id, workspace.id)
    await restoreFolderForUser(owner.id, root.id, workspace.id)
    expect(await db.query.notes.findFirst({ where: eq(notes.id, old.id) })).toMatchObject(earlier)
    expect(await db.query.folders.findFirst({ where: eq(folders.id, oldChild.id) })).toMatchObject(earlier)
    expect(await db.query.files.findFirst({ where: eq(files.id, oldFile.id) })).toMatchObject(earlier)
    expect(await db.query.notes.findFirst({ where: eq(notes.id, active.id) })).toMatchObject({ deletedAt: null })
  })

  it('soft-deletes, restores, and permanently deletes folder trees with descendant files', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const parent = await insertFolder(workspace.id, { name: 'Archive' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: parent.id })
    const note = await insertNote(workspace.id, { name: 'Draft', parentFolderId: child.id })
    const file = await insertFile(workspace.id, {
      name: 'Draft.png',
      path: 'Archive/Child/Draft.png',
      parentFolderId: child.id,
      storageKey: `${workspace.id}/Archive/Child/Draft.png`,
      createdByUserId: owner.id,
    })
    await insertNote(workspace.id, { name: 'Draft' })

    await deleteNoteForUser(owner.id, note.id, workspace.id)
    await deleteFolderForUser(owner.id, parent.id, workspace.id)
    const trashedFile = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    const trash = await listTrashForUser(owner.id, workspace.id)
    const restoredNote = await restoreNoteForUser(owner.id, note.id, workspace.id)
    const restoredFolder = await restoreFolderForUser(owner.id, parent.id, workspace.id)
    const restoredFile = await db.query.files.findFirst({ where: eq(files.id, file.id) })

    expect(trash.map((item) => `${item.path ? `${item.path}/` : ''}${item.name}`.replaceAll(' / ', '/'))).toEqual([
      'Archive',
      'Archive/Child',
      'Archive/Child/Draft.png',
      'Archive/Child/Draft',
    ])
    expect(trashedFile).toMatchObject({
      state: 'deleted',
      deletedAt: expect.any(String),
    })
    expect(restoredNote).toMatchObject({
      name: 'Draft 1',
      parentFolderId: null,
      deletedAt: null,
      deletedBy: null,
    })
    expect(restoredFolder).toMatchObject({
      name: 'Archive',
      parentFolderId: null,
      deletedAt: null,
      deletedBy: null,
    })

    const restoredChild = await db.query.folders.findFirst({ where: eq(folders.id, child.id) })
    expect(restoredChild).toMatchObject({ deletedAt: null, deletedBy: null })
    expect(restoredFile).toMatchObject({ state: 'ready', deletedAt: null })

    await deleteFolderForUser(owner.id, parent.id, workspace.id)
    await permanentlyDeleteFolderForUser(owner.id, parent.id, workspace.id)
    const removedFile = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(removedFile).toBeUndefined()
  })

  it('restores a folder tree with a sibling-safe root name when the original root name is taken', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-restore-conflict') })
    await insertMember(workspace.id, owner.id, 'owner')
    const parent = await insertFolder(workspace.id, { name: 'Archive' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: parent.id })
    const note = await insertNote(workspace.id, { name: 'Draft', parentFolderId: child.id })

    await deleteFolderForUser(owner.id, parent.id, workspace.id)
    await insertFolder(workspace.id, { name: 'Archive' })

    const restored = await restoreFolderForUser(owner.id, parent.id, workspace.id)
    const restoredChild = await db.query.folders.findFirst({ where: eq(folders.id, child.id) })
    const restoredNote = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })

    expect(restored).toMatchObject({
      name: 'Archive 1',
      parentFolderId: null,
      deletedAt: null,
    })
    expect(restoredChild).toMatchObject({ deletedAt: null, deletedBy: null })
    expect(restoredNote).toMatchObject({ deletedAt: null, deletedBy: null })
  })

  it('renames, moves, trashes, and restores ready files with logical path updates', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('resource-files') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Assets' })
    await insertFile(workspace.id, {
      name: 'doc.png',
      path: 'doc.png',
      storageKey: `${workspace.id}/doc.png`,
      createdByUserId: owner.id,
    })
    await insertFile(workspace.id, {
      name: 'doc 1.png',
      path: 'Assets/doc 1.png',
      parentFolderId: folder.id,
      storageKey: `${workspace.id}/Assets/doc 1.png`,
      createdByUserId: owner.id,
    })
    const file = await insertFile(workspace.id, {
      name: 'report.png',
      path: 'report.png',
      storageKey: `${workspace.id}/report.png`,
      createdByUserId: owner.id,
    })
    await createStoredFile(file.storageKey)

    const renamed = await renameFileForUser(owner.id, file.id, 'doc', workspace.id)
    const moved = await moveFileForUser(owner.id, file.id, folder.id, workspace.id)
    await deleteFileForUser(owner.id, workspace.id, file.id)
    const deleted = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    const restored = await restoreFileForUser(owner.id, workspace.id, file.id)

    expect(renamed.name).not.toBe('doc.png')
    expect(renamed.parentFolderId).toBeNull()
    expectPngFilePath(renamed, null)
    expect(moved.name).not.toBe('doc 1.png')
    expect(moved.parentFolderId).toBe(folder.id)
    expectPngFilePath(moved, 'Assets')
    expect(deleted).toMatchObject({
      state: 'deleted',
      deletedAt: expect.any(String),
    })
    expect(restored).toMatchObject({
      state: 'ready',
      deletedAt: null,
      parentFolderId: folder.id,
    })
    expectPngFilePath(restored, 'Assets')

    const stored = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(stored?.storageKey).toMatch(workspace.id + '/.revisions/' + file.id + '/')
    expect(stored?.storageKey).toBe(deleted?.storageKey)
  })

  it('rejects file rename when the stored object is missing without changing the row', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('missing-file-object') })
    await insertMember(workspace.id, owner.id, 'owner')
    const file = await insertFile(workspace.id, {
      name: 'missing.pdf',
      path: 'missing.pdf',
      storageKey: `${workspace.id}/missing.pdf`,
      createdByUserId: owner.id,
    })

    await expect(renameFileForUser(owner.id, file.id, 'renamed', workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })

    const unchanged = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(unchanged).toMatchObject({
      name: 'missing.pdf',
      path: 'missing.pdf',
      storageKey: `${workspace.id}/missing.pdf`,
    })
  })
})
