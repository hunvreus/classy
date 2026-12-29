import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'

import { deployment } from '@/server/deployment'
import { db } from '@/db'
import { files, folders, shares, workspaces } from '@/db/app-schema'
import { newFileKey } from '@/server/files/objects'
import { pathForStorageKey } from '@/server/files/storage'
import {
  deleteFileForUser,
  getTrashedFileForUser,
  readFileContentForUser,
  moveFileForUser,
  permanentlyDeleteFileForUser,
  renameFileForUser,
  resolveFileHrefForNote,
  reserveFileForNote,
  restoreFileForUser,
  uploadReservedFile,
  updateFileFavoriteForUser,
} from '@/server/files/service'
import {
  id,
  insertFile,
  insertFolder,
  insertMember,
  insertNote,
  insertShare,
  insertUser,
  insertWorkspace,
} from './helpers'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'

describeDb('file permission database integration', () => {
  setupDbTests()

  it('validates image access before checking the account and object revision', async () => {
    const owner = await insertUser()
    const other = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const fileId = id('image')
    const key = newFileKey(workspace.id, fileId)
    await insertFile(workspace.id, { id: fileId, storageKey: key, createdByUserId: owner.id })
    await createStoredFile(key)
    const load = (user: string, tag?: string) => readFileContentForUser(user, workspace.id, fileId, false, tag)
    const first = await load(owner.id)
    await new Response(first.stream).arrayBuffer()
    if (!('etag' in first)) throw new Error('Missing image validator')
    expect(first.etag).not.toContain(key)
    expect((await load(owner.id, '"old", W/' + first.etag)).stream).toBeNull()
    await expect(load(other.id, first.etag)).rejects.toMatchObject({ status: 404 })
    await insertMember(workspace.id, other.id, 'member')
    const otherCopy = await load(other.id, first.etag)
    expect(otherCopy.stream).not.toBeNull()
    await new Response(otherCopy.stream).arrayBuffer()
    const next = newFileKey(workspace.id, fileId)
    await createStoredFile(next)
    await db.update(files).set({ storageKey: next }).where(eq(files.id, fileId))
    const updated = await load(owner.id, first.etag)
    expect(updated.stream).not.toBeNull()
    await new Response(updated.stream).arrayBuffer()
    expect(updated).not.toMatchObject({ etag: first.etag })
  })

  it('claims an upload exactly once with transactional capacity checks', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const upload = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'photo.png')
    const reservation = await reserveFileForNote(owner.id, {
      workspaceId: workspace.id, noteId: note.id, fileName: upload.name, size: upload.size,
    })
    const original = deployment.checkCapacity
    try {
      deployment.checkCapacity = async () => {}
      const attempts = await Promise.allSettled([1, 2].map(() =>
        uploadReservedFile(owner.id, workspace.id, reservation.id, upload)))
      expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1)
      expect(attempts.find(attempt => attempt.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
      expect((await db.query.files.findFirst({ where: eq(files.id, reservation.id) }))?.state).toBe('ready')
    } finally {
      deployment.checkCapacity = original
    }
  })

  it('applies the current workspace policy when a reserved upload resumes', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const file = pngFile('diagram.png')
    const row = await reserveFileForNote(owner.id, {
      workspaceId: workspace.id, noteId: note.id, fileName: file.name, size: file.size,
    })
    const setImages = (images: boolean) => db.update(workspaces)
      .set({ config: { files: { allowed: { images } } } }).where(eq(workspaces.id, workspace.id))
    await setImages(false)
    await expect(uploadReservedFile(owner.id, workspace.id, row.id, file)).rejects.toMatchObject({
      code: 'uploads_disabled',
    })
    expect((await db.query.files.findFirst({ where: eq(files.id, row.id) }))?.state).not.toBe('ready')
    await setImages(true)
    expect((await uploadReservedFile(owner.id, workspace.id, row.id, file)).id).toBe(row.id)
  })

  it('owns independent bytes when an attachment name is reused after trash', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const upload = async (suffix: string) => {
      const fileName = 'diagram.png'
      const file = new File([pngFile(fileName), suffix], fileName, { type: 'image/png' })
      const row = await reserveFileForNote(owner.id, { workspaceId: workspace.id, noteId: note.id, fileName, size: file.size })
      await uploadReservedFile(owner.id, workspace.id, row.id, file)
      return (await db.query.files.findFirst({ where: eq(files.id, row.id) }))!
    }
    const old = await upload('old')
    await deleteFileForUser(owner.id, workspace.id, old.id)
    const current = await upload('new')
    expect(old.path).toBe(current.path)
    expect(old.storageKey).not.toBe(current.storageKey)
    const restored = await restoreFileForUser(owner.id, workspace.id, old.id)
    expect(restored.path).not.toBe(current.path)
    expect((await readFile(pathForStorageKey(old.storageKey))).subarray(8).toString()).toBe('old')
    await deleteFileForUser(owner.id, workspace.id, old.id)
    await permanentlyDeleteFileForUser(owner.id, workspace.id, old.id)
    expect((await readFile(pathForStorageKey(current.storageKey))).subarray(8).toString()).toBe('new')
  })

  it('never promotes a reservation to a ready file by restoring it', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const row = await reserveFileForNote(owner.id, {
      workspaceId: workspace.id, noteId: note.id, fileName: 'photo.png', size: 8,
    })
    await deleteFileForUser(owner.id, workspace.id, row.id)
    await restoreFileForUser(owner.id, workspace.id, row.id)
    expect(await db.query.files.findFirst({ where: eq(files.id, row.id) })).toMatchObject({ state: 'reserved' })
    await uploadReservedFile(owner.id, workspace.id, row.id, pngFile('photo.png'))
    const before = await db.query.files.findFirst({ where: eq(files.id, row.id) })
    await restoreFileForUser(owner.id, workspace.id, row.id)
    expect(await db.query.files.findFirst({ where: eq(files.id, row.id) })).toEqual(before)
  })

  it('protects a live legacy object when purging a trashed row with the same key', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const row = { name: 'diagram.png', path: 'diagram.png', createdByUserId: owner.id }
    const old = await insertFile(workspace.id, row)
    await deleteFileForUser(owner.id, workspace.id, old.id)
    const live = await insertFile(workspace.id, row)
    await createStoredFile(live.storageKey)
    await permanentlyDeleteFileForUser(owner.id, workspace.id, old.id)
    expect(await readFile(pathForStorageKey(live.storageKey))).toHaveLength(4)
  })

  it('lets folder viewers favorite folder files but not root files or writes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const viewer = await insertUser({ email: `${id('viewer')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-view') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Shared assets' })
    const childFile = await insertFile(workspace.id, {
      name: 'child.png',
      path: 'Shared assets/child.png',
      parentFolderId: folder.id,
      createdByUserId: owner.id,
    })
    const rootFile = await insertFile(workspace.id, {
      name: 'root.png',
      path: 'root.png',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: viewer.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await expect(updateFileFavoriteForUser(viewer.id, childFile.id, true, workspace.id)).resolves.toMatchObject({
      id: childFile.id,
      favorite: true,
    })
    await expect(updateFileFavoriteForUser(viewer.id, rootFile.id, true, workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(renameFileForUser(viewer.id, childFile.id, 'renamed', workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('lets folder editors rename files but reserves moves and trash for full access', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const editor = await insertUser({ email: `${id('editor')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-edit') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Editable assets' })
    const childFolder = await insertFolder(workspace.id, {
      name: 'Child',
      parentFolderId: folder.id,
    })
    const file = await insertFile(workspace.id, {
      name: 'asset.png',
      path: 'Editable assets/asset.png',
      parentFolderId: folder.id,
      storageKey: `${workspace.id}/Editable assets/asset.png`,
      createdByUserId: owner.id,
    })
    await createStoredFile(file.storageKey)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: editor.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await updateFileFavoriteForUser(editor.id, file.id, true, workspace.id)

    const renamed = await renameFileForUser(editor.id, file.id, 'renamed', workspace.id)
    expect(renamed.name).toBe('renamed.png')
    expect(renamed.favorite).toBe(true)

    await expect(moveFileForUser(editor.id, file.id, childFolder.id, workspace.id)).rejects.toMatchObject({ status: 404 })
    const original = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(original).toMatchObject({ parentFolderId: folder.id, path: 'Editable assets/renamed.png' })
    expect(await readFile(pathForStorageKey(original!.storageKey))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    expect(renamed.permissions).toMatchObject({ canRename: true, canMove: false, canDelete: false })

    await expect(deleteFileForUser(editor.id, workspace.id, file.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('lets folder full-access users trash and restore but reserves permanent deletion for admins', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const manager = await insertUser({ email: `${id('manager')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-full') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Managed assets' })
    const file = await insertFile(workspace.id, {
      name: 'asset.png',
      path: 'Managed assets/asset.png',
      parentFolderId: folder.id,
      storageKey: `${workspace.id}/Managed assets/asset.png`,
      createdByUserId: owner.id,
    })
    await createStoredFile(file.storageKey)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: manager.id,
      accessLevel: 'full_access',
      createdByUserId: owner.id,
    })

    await deleteFileForUser(manager.id, workspace.id, file.id)
    let row = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(row).toMatchObject({ deletedAt: expect.any(String), state: 'deleted' })

    const outsider = await insertUser({ email: `${id('outsider')}@example.com` })
    const preview = await getTrashedFileForUser(manager.id, workspace.id, file.id)
    expect(preview).not.toHaveProperty('storageKey')
    expect(preview.deletedAt).toBeTruthy()
    await expect(getTrashedFileForUser(manager.id, id('other'), file.id)).rejects.toMatchObject({ status: 404 })
    await expect(readFileContentForUser(manager.id, workspace.id, file.id)).rejects.toMatchObject({ status: 404 })
    await expect(readFileContentForUser(outsider.id, workspace.id, file.id, true)).rejects.toMatchObject({ status: 404 })
    const bytes = await readFileContentForUser(manager.id, workspace.id, file.id, true)
    expect((await new Response(bytes.stream).arrayBuffer()).byteLength).toBeGreaterThan(0)

    const restored = await restoreFileForUser(manager.id, workspace.id, file.id)
    await expect(getTrashedFileForUser(manager.id, workspace.id, file.id)).rejects.toMatchObject({ status: 404 })
    expect(restored).toMatchObject({
      id: file.id,
      deletedAt: null,
      parentFolderId: folder.id,
    })

    await deleteFileForUser(manager.id, workspace.id, file.id)
    await expect(permanentlyDeleteFileForUser(manager.id, workspace.id, file.id)).rejects.toMatchObject({ status: 403 })
    await permanentlyDeleteFileForUser(owner.id, workspace.id, file.id)
    row = await db.query.files.findFirst({ where: eq(files.id, file.id) })
    expect(row).toBeUndefined()
  })

  it('denies file reservation from directly shared notes under hidden parents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-note-file')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-reserve-hidden') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden uploads' })
    const note = await insertNote(workspace.id, {
      name: 'Shared note',
      parentFolderId: hiddenFolder.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(reserveFileForNote(shared.id, {
      fileName: 'secret.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })

    const created = await db.query.files.findMany({ where: eq(files.workspaceId, workspace.id) })
    expect(created).toHaveLength(0)
  })

  it('allows file reservation when the destination folder is shared editable', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-folder-file')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-reserve-visible') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Shared uploads' })
    const note = await insertNote(workspace.id, {
      name: 'Folder note',
      parentFolderId: folder.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(reserveFileForNote(shared.id, {
      fileName: 'visible.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })).resolves.toMatchObject({
      href: 'visible.png',
      name: 'visible.png',
      parentFolderId: folder.id,
      path: 'Shared uploads/visible.png',
      state: 'reserved',
    })
  })

  it('projects generated file paths for shared folders under hidden ancestors', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-hidden-file')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-projection') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, { name: 'Secret' })
    const visibleFolder = await insertFolder(workspace.id, {
      name: 'Visible uploads',
      parentFolderId: hiddenRoot.id,
    })
    const childFolder = await insertFolder(workspace.id, {
      name: 'Child',
      parentFolderId: visibleFolder.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Folder note',
      parentFolderId: visibleFolder.id,
      content: '![[visible.png]]',
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: visibleFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    const reserved = await reserveFileForNote(shared.id, {
      fileName: 'visible.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })
    expect(reserved).toMatchObject({
      href: 'visible.png',
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/visible.png',
    })

    const uploaded = await uploadReservedFile(shared.id, workspace.id, reserved.id, pngFile('visible.png'))
    expect(uploaded).toMatchObject({
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/visible.png',
    })

    const resolved = await resolveFileHrefForNote(shared.id, workspace.id, note.id, 'visible.png')
    expect(resolved).toMatchObject({
      id: reserved.id,
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/visible.png',
      resolvedPath: 'Visible uploads/visible.png',
    })

    const projected = JSON.stringify({ reserved, resolved, uploaded })
    expect(projected).not.toContain(hiddenRoot.id)
    expect(projected).not.toContain('Secret')
    expect(projected).not.toContain('Secret/Visible uploads')

    const renamed = await renameFileForUser(shared.id, reserved.id, 'renamed', workspace.id)
    expect(renamed).toMatchObject({
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/renamed.png',
    })
    await expect(moveFileForUser(shared.id, reserved.id, childFolder.id, workspace.id)).rejects.toMatchObject({ status: 404 })
    await db.update(shares).set({ accessLevel: 'full_access' }).where(eq(shares.resourceId, visibleFolder.id))
    const moved = await moveFileForUser(shared.id, reserved.id, childFolder.id, workspace.id)
    expect(moved).toMatchObject({
      parentFolderId: childFolder.id,
      path: 'Visible uploads/Child/renamed.png',
    })
    await deleteFileForUser(shared.id, workspace.id, reserved.id)
    const trashed = await getTrashedFileForUser(shared.id, workspace.id, reserved.id)
    const restored = await restoreFileForUser(shared.id, workspace.id, reserved.id)
    const retried = await restoreFileForUser(shared.id, workspace.id, reserved.id)
    for (const file of [trashed, restored, retried]) {
      expect(file.path).toBe(moved.path)
      expect(file).not.toHaveProperty('storageKey')
    }
    const mutationProjection = JSON.stringify({ moved, renamed, trashed, restored, retried })
    expect(mutationProjection).not.toContain(hiddenRoot.id)
    expect(mutationProjection).not.toContain('Secret')
  })

  it('looks up Unicode attachment paths without losing the stored casing', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const file = await insertFile(workspace.id, {
      name: 'Résumé.png', path: 'Résumé.png', createdByUserId: owner.id,
    })
    await expect(resolveFileHrefForNote(owner.id, workspace.id, note.id, 'résumé.png')).resolves.toMatchObject({
      id: file.id, path: 'Résumé.png',
    })
  })

  it('does not resolve referenced files from directly shared notes without file access', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-hidden-ref')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('file-resolve-hidden'),
      config: { links: { path: 'shortest', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden files' })
    const file = await insertFile(workspace.id, {
      name: 'secret.png',
      path: 'Hidden files/secret.png',
      parentFolderId: hiddenFolder.id,
      createdByUserId: owner.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Shared note',
      parentFolderId: hiddenFolder.id,
      content: '![[secret.png]]',
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await expect(resolveFileHrefForNote(owner.id, workspace.id, note.id, 'secret.png')).resolves.toMatchObject({
      id: file.id,
      path: 'Hidden files/secret.png',
      resolvedPath: 'Hidden files/secret.png',
    })
    await expect(resolveFileHrefForNote(shared.id, workspace.id, note.id, 'secret.png')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('resolves simultaneous first uploads to one configured folder tree', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id, {
      config: { files: { base: 'workspace-root', path: 'Attachments/Images' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const reserve = () => reserveFileForNote(owner.id, {
      fileName: 'picture.png', noteId: note.id, size: 8, workspaceId: workspace.id,
    })
    await Promise.all([reserve(), reserve()])
    const rows = await db.query.files.findMany({ where: eq(files.workspaceId, workspace.id) })
    expect(rows.map(row => row.path).sort()).toEqual(['Attachments/Images/picture 1.png', 'Attachments/Images/picture.png'])
    expect(await db.query.folders.findMany({ where: eq(folders.workspaceId, workspace.id) })).toHaveLength(2)
  })

  it('denies configured root upload destinations before creating folders for shared-only users', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-root-upload')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('file-root-upload'),
      config: { files: { base: 'workspace-root', path: 'Attachments' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Shared notes' })
    const note = await insertNote(workspace.id, {
      name: 'Shared note',
      parentFolderId: folder.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(reserveFileForNote(shared.id, {
      fileName: 'blocked.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })

    const [fileRows, folderRows] = await Promise.all([
      db.query.files.findMany({ where: eq(files.workspaceId, workspace.id) }),
      db.query.folders.findMany({ where: eq(folders.workspaceId, workspace.id) }),
    ])
    expect(fileRows).toHaveLength(0)
    expect(folderRows.map((row) => row.name)).not.toContain('Attachments')
  })

})

function pngFile(name: string) {
  return new File([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ], name, { type: 'image/png' })
}

async function createStoredFile(storageKey: string) {
  const path = pathForStorageKey(storageKey)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
}
