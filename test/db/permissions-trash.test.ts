import { expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'

import { restoreFileForUser } from '@/server/files/service'
import { createFolderForWorkspace, createNoteForWorkspace } from '@/server/workspace/entry'
import * as permissions from '@/server/workspace/permissions'
import { db } from '@/db'
import { invalidateCollabResourceAccess } from '@/server/collab/invalidation'
import { reindexNoteRefs } from '@/server/refs/service'
import * as projection from '@/server/workspace/projection'
import { folders, notes, refs, workspaces } from '@/db/app-schema'
import { updateNoteLocksForUser, getNoteForUser, deleteNoteForUser, permanentlyDeleteNoteForUser, restoreNoteForUser } from '@/server/workspace/note'
import { deleteFolderForUser, permanentlyDeleteFolderForUser, restoreFolderForUser } from '@/server/workspace/folder'
import { listTrashForUser } from '@/server/workspace/trash'
import { getWorkspaceMetadata, getWorkspaceView, listAccessibleWorkspacesForUser, resolveWorkspaceHandleForUser } from '@/server/workspace/view'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'
import { id, insertFile, insertFolder, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'

describeDb('trash permission database integration', () => {
  setupDbTests()

  it('loads a whole shared trash branch with one set of grants and no per-note access queries', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const parent = await insertFolder(workspace.id, { name: 'Parent' })
    const folder = await insertFolder(workspace.id, { name: 'Child', parentFolderId: parent.id })
    for (const [id, level] of [[parent.id, 'view'], [folder.id, 'full_access']] as const) {
      await insertShare({
        workspaceId: workspace.id, resourceType: 'folder', resourceId: id,
        granteeType: 'user', granteeId: guest.id, accessLevel: level, createdByUserId: owner.id,
      })
    }
    const deletedAt = new Date().toISOString()
    await insertNote(workspace.id, { parentFolderId: parent.id, name: 'View only', deletedAt })
    for (let i = 0; i < 12; i++) {
      await insertNote(workspace.id, { parentFolderId: folder.id, name: 'Draft ' + i, deletedAt })
    }
    const check = vi.spyOn(permissions, 'requireNoteAccess')
    const grants = vi.spyOn(projection, 'listSharedRowsForUser')
    try {
      const result = await listTrashForUser(guest.id, workspace.id)
      expect(result).toHaveLength(12)
      expect(result.every(row => row.path === 'Parent / Child')).toBe(true)
      expect(check).not.toHaveBeenCalled()
      expect(grants).toHaveBeenCalledOnce()
      await db.update(workspaces).set({ suspendedAt: deletedAt }).where(eq(workspaces.id, workspace.id))
      expect(await listTrashForUser(guest.id, workspace.id)).toEqual([])
    } finally {
      check.mockRestore()
      grants.mockRestore()
    }
  })

  it.each(['trash', 'lock'])('rejects stale %s after the note is trashed by another writer', async action => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const deletedAt = '2026-08-29T12:00:00.000Z'
    const original = permissions.requireNoteAccess
    const access = vi.spyOn(permissions, 'requireNoteAccess').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await db.update(notes).set({ deletedAt }).where(eq(notes.id, note.id))
      return result
    })
    try {
      const change = action === 'trash'
        ? deleteNoteForUser(owner.id, note.id, workspace.id)
        : updateNoteLocksForUser(owner.id, note.id, { locked: true }, workspace.id)
      await expect(change).rejects.toMatchObject({ status: 409 })
      expect(await db.query.notes.findFirst({ where: eq(notes.id, note.id) })).toMatchObject({ locked: false, deletedAt })
    } finally {
      access.mockRestore()
    }
  })

  it('leaves a moved folder and its incoming links alone during a stale trash request', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const root = await insertFolder(workspace.id)
    const folder = await insertFolder(workspace.id, { name: 'Source' })
    const target = await insertNote(workspace.id, { parentFolderId: folder.id, name: 'Target' })
    const source = await insertNote(workspace.id, { name: 'Outside', content: '[[Target]]' })
    await reindexNoteRefs(source)
    const original = permissions.requireFolderAccess
    const access = vi.spyOn(permissions, 'requireFolderAccess').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await db.update(folders).set({ parentFolderId: root.id }).where(eq(folders.id, folder.id))
      return result
    })
    try {
      await expect(deleteFolderForUser(owner.id, folder.id, workspace.id)).rejects.toMatchObject({ status: 409 })
      expect(await db.query.notes.findFirst({ where: eq(notes.id, target.id) })).toMatchObject({ deletedAt: null })
      expect(await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })).toMatchObject({ targetId: target.id })
    } finally {
      access.mockRestore()
    }
  })

  it('invalidates collaboration across a subtree larger than the Worker binding limit', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const folder = await insertFolder(workspace.id)
    for (let i = 0; i < 105; i++) {
      await insertFolder(workspace.id, { parentFolderId: folder.id, name: 'Folder ' + i })
    }
    await expect(invalidateCollabResourceAccess({
      workspaceId: workspace.id, resourceType: 'folder', resourceId: folder.id,
    })).resolves.toBeUndefined()
  })

  it('rejects creation under a destination trashed after permission checks', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const parent = await insertFolder(workspace.id, { deletedAt: new Date().toISOString() })
    await expect(createFolderForWorkspace(workspace.id, parent.id)).rejects.toMatchObject({ status: 404 })
    await expect(createNoteForWorkspace(workspace.id, parent.id, '', { kind: 'user', userId: owner.id }, 'create'))
      .rejects.toMatchObject({ status: 404 })
  })

  it('does not move inherited guest shares into the workspace root on partial restore', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const shared = await insertFolder(workspace.id, { name: 'Shared' })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'folder', resourceId: shared.id,
      granteeType: 'user', granteeId: guest.id, accessLevel: 'full_access', createdByUserId: owner.id,
    })
    const deletedAt = '2026-03-05T00:00:00.000Z'
    const parent = await insertFolder(workspace.id, { name: 'Parent', parentFolderId: shared.id, deletedAt })
    const child = { parentFolderId: parent.id, deletedAt }
    const note = await insertNote(workspace.id, child)
    const folder = await insertFolder(workspace.id, child)
    const file = await insertFile(workspace.id, { ...child, state: 'reserved', createdByUserId: owner.id })
    await expect(restoreNoteForUser(guest.id, note.id, workspace.id)).rejects.toMatchObject({ status: 409 })
    await expect(restoreFolderForUser(guest.id, folder.id, workspace.id)).rejects.toMatchObject({ status: 409 })
    await expect(restoreFileForUser(guest.id, workspace.id, file.id)).rejects.toMatchObject({ status: 409 })
    await expect(restoreNoteForUser(owner.id, note.id, workspace.id)).resolves.toMatchObject({ parentFolderId: null })
    await restoreFolderForUser(guest.id, parent.id, workspace.id)
    expect(await listTrashForUser(guest.id, workspace.id)).toEqual([])
  })

  it('keeps direct full access when the only shared child is restored without its parent', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const deletedAt = new Date().toISOString()
    const parent = await insertFolder(workspace.id, { deletedAt })
    const note = await insertNote(workspace.id, { deletedAt, parentFolderId: parent.id })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id,
      granteeType: 'user', granteeId: guest.id, accessLevel: 'full_access', createdByUserId: owner.id,
    })
    await expect(restoreNoteForUser(guest.id, note.id, workspace.id)).resolves.toMatchObject({ parentFolderId: null })
    await expect(getNoteForUser(guest.id, note.id, workspace.id)).resolves.toMatchObject({ id: note.id })
  })

  it('does not resurrect links or emit a false restore after concurrent purge', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { content: '[Example](https://example.org)', deletedAt: new Date().toISOString() })
    const original = permissions.requireNoteAccess
    const access = vi.spyOn(permissions, 'requireNoteAccess').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await db.delete(notes).where(eq(notes.id, note.id))
      return result
    })
    try {
      await expect(restoreNoteForUser(owner.id, note.id, workspace.id)).rejects.toMatchObject({ status: 409 })
    } finally {
      access.mockRestore()
    }
  })

  it.each(['note', 'folder'] as const)('keeps a guest route to restore their only shared %s until it is purged', async resourceType => {
    const owner = await insertUser()
    const guest = await insertUser()
    const editor = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const insert = resourceType === 'note' ? insertNote : insertFolder
    const deleted = await insert(workspace.id, { deletedAt: new Date().toISOString(), deletedBy: guest.id })
    for (const [person, accessLevel] of [[guest, 'full_access'], [editor, 'edit']] as const) {
      await insertShare({
        workspaceId: workspace.id, resourceType, resourceId: deleted.id, granteeType: 'user',
        granteeId: person.id, accessLevel, createdByUserId: owner.id,
      })
    }

    const expectHidden = async (userId: string) => {
      await expect(resolveWorkspaceHandleForUser(userId, workspace.handle)).rejects.toMatchObject({ status: 404 })
      await expect(getWorkspaceMetadata(userId, workspace.id)).rejects.toMatchObject({ status: 404 })
      await expect(getWorkspaceView(userId, workspace.id)).rejects.toMatchObject({ status: 404 })
      expect((await listAccessibleWorkspacesForUser(userId)).map(item => item.id)).not.toContain(workspace.id)
    }
    await expectHidden(editor.id)
    await expect(resolveWorkspaceHandleForUser(guest.id, workspace.handle)).resolves.toMatchObject({ id: workspace.id })
    expect((await listAccessibleWorkspacesForUser(guest.id)).map(item => item.id)).toContain(workspace.id)
    expect((await listTrashForUser(guest.id, workspace.id)).map(item => item.id)).toEqual([deleted.id])

    const purge = resourceType === 'note' ? permanentlyDeleteNoteForUser : permanentlyDeleteFolderForUser
    await purge(owner.id, deleted.id, workspace.id)
    await expectHidden(guest.id)
  })

  it('denies trash management to shared edit users', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const editor = await insertUser({ email: `${id('editor')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('edit-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const activeNote = await insertNote(workspace.id, { name: 'Editable' })
    const deletedNote = await insertNote(workspace.id, {
      name: 'Deleted editable',
      deletedAt: '2026-01-02T00:00:00.000Z',
      deletedBy: owner.id,
    })

    for (const note of [activeNote, deletedNote]) {
      await insertShare({
        workspaceId: workspace.id,
        resourceType: 'note',
        resourceId: note.id,
        granteeType: 'user',
        granteeId: editor.id,
        accessLevel: 'edit',
        createdByUserId: owner.id,
      })
    }

    await expect(deleteNoteForUser(editor.id, activeNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
    await expect(restoreNoteForUser(editor.id, deletedNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
    await expect(permanentlyDeleteNoteForUser(editor.id, deletedNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
    await expect(listTrashForUser(editor.id, workspace.id)).resolves.toEqual([])
    const access = vi.spyOn(projection, 'listSharedRowsForUser').mockRejectedValueOnce(new Error('database unavailable'))
    try {
      await expect(listTrashForUser(editor.id, workspace.id)).rejects.toThrow('database unavailable')
    } finally {
      access.mockRestore()
    }
  })

  it('allows shared full_access users to restore scoped trash and reserves permanent deletion for admins', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-full')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('full-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const deletedDirect = await insertNote(workspace.id, {
      name: 'Shared direct',
      deletedAt: '2026-01-03T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const deletedForRestore = await insertNote(workspace.id, {
      name: 'Shared restore',
      deletedAt: '2026-01-04T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const deletedHidden = await insertNote(workspace.id, {
      name: 'Hidden',
      deletedAt: '2026-01-05T00:00:00.000Z',
      deletedBy: owner.id,
    })

    for (const note of [deletedDirect, deletedForRestore]) {
      await insertShare({
        workspaceId: workspace.id,
        resourceType: 'note',
        resourceId: note.id,
        granteeType: 'user',
        granteeId: shared.id,
        accessLevel: 'full_access',
        createdByUserId: owner.id,
      })
    }

    const view = await getWorkspaceView(shared.id, workspace.id)
    expect(view.permissions).toMatchObject({
      membershipRole: null,
      canCreateRootEntries: false,
      canManageWorkspace: false,
      canUseTrash: true,
    })

    await expect(listTrashForUser(shared.id, workspace.id)).resolves.toEqual([
      expect.objectContaining({ id: deletedForRestore.id, kind: 'note' }),
      expect.objectContaining({ id: deletedDirect.id, kind: 'note' }),
    ])
    expect((await listTrashForUser(shared.id, workspace.id)).map((item) => item.id)).not.toContain(deletedHidden.id)

    const restored = await restoreNoteForUser(shared.id, deletedForRestore.id, workspace.id)
    expect(restored.deletedAt).toBeNull()

    await expect(permanentlyDeleteNoteForUser(shared.id, deletedDirect.id, workspace.id)).rejects.toMatchObject({ status: 403 })
    await permanentlyDeleteNoteForUser(owner.id, deletedDirect.id, workspace.id)
    await expect(getNoteForUser(shared.id, deletedDirect.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('permits inherited full_access restoration without permanent deletion', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-folder')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('folder-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, {
      name: 'Shared folder',
      deletedAt: '2026-01-03T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const childNote = await insertNote(workspace.id, {
      name: 'Child note',
      parentFolderId: folder.id,
      deletedAt: '2026-01-04T00:00:00.000Z',
      deletedBy: owner.id,
    })

    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'full_access',
      createdByUserId: owner.id,
    })

    expect((await listTrashForUser(shared.id, workspace.id)).map((item) => item.id).sort()).toEqual([
      childNote.id,
      folder.id,
    ].sort())

    const restoredFolder = await restoreFolderForUser(shared.id, folder.id, workspace.id)
    expect(restoredFolder.deletedAt).toBeNull()

    await db.update(notes).set({ deletedAt: '2026-01-05T00:00:00.000Z', deletedBy: owner.id }).where(eq(notes.id, childNote.id))
    await expect(permanentlyDeleteNoteForUser(shared.id, childNote.id, workspace.id)).rejects.toMatchObject({ status: 403 })
    await permanentlyDeleteNoteForUser(owner.id, childNote.id, workspace.id)
    await expect(getNoteForUser(shared.id, childNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('projects trash paths for shared-only users without hidden ancestors', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-trash-paths')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('trash-paths') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, {
      name: 'Secret',
      deletedAt: '2026-01-02T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const visibleFolder = await insertFolder(workspace.id, {
      name: 'Visible',
      parentFolderId: hiddenRoot.id,
      deletedAt: '2026-01-03T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const directNote = await insertNote(workspace.id, {
      name: 'Direct note',
      parentFolderId: hiddenRoot.id,
      deletedAt: '2026-01-04T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const childNote = await insertNote(workspace.id, {
      name: 'Child note',
      parentFolderId: visibleFolder.id,
      deletedAt: '2026-01-05T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const childFile = await insertFile(workspace.id, {
      name: 'child.png',
      parentFolderId: visibleFolder.id,
      path: 'Secret/Visible/child.png',
      createdByUserId: owner.id,
      deletedAt: '2026-01-06T00:00:00.000Z',
    })

    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: directNote.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'full_access',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: visibleFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'full_access',
      createdByUserId: owner.id,
    })

    const [memberTrash, sharedTrash] = await Promise.all([
      listTrashForUser(owner.id, workspace.id),
      listTrashForUser(shared.id, workspace.id),
    ])
    const memberById = new Map(memberTrash.map((item) => [item.id, item]))
    const sharedById = new Map(sharedTrash.map((item) => [item.id, item]))

    expect(memberById.get(visibleFolder.id)?.path).toBe('Secret')
    expect(memberById.get(directNote.id)?.path).toBe('Secret')
    expect(memberById.get(childNote.id)?.path).toBe('Secret / Visible')
    expect(memberById.get(childFile.id)?.path).toBe('Secret / Visible')

    expect(sharedById.get(visibleFolder.id)?.path).toBe('')
    expect(sharedById.get(directNote.id)?.path).toBe('')
    expect(sharedById.get(childNote.id)?.path).toBe('Visible')
    expect(sharedById.get(childFile.id)?.path).toBe('Visible')

    expect(sharedTrash.map((item) => item.path)).not.toContain('Secret')
    expect(sharedTrash.map((item) => item.path)).not.toContain('Secret / Visible')
    expect(sharedTrash.map((item) => item.id)).not.toContain(hiddenRoot.id)
    expect(sharedTrash.map((item) => item.name)).not.toContain('Secret')
  })

  it('filters trashed files for shared-only users by parent-folder access', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared-files')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('file-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    const sharedFolder = await insertFolder(workspace.id, { name: 'Shared files' })
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden files' })
    const visibleFile = await insertFile(workspace.id, {
      name: 'visible.png',
      parentFolderId: sharedFolder.id,
      path: 'Shared files/visible.png',
      createdByUserId: owner.id,
      deletedAt: '2026-01-03T00:00:00.000Z',
    })
    const sibling = await insertFile(workspace.id, {
      name: 'sibling.png',
      parentFolderId: sharedFolder.id,
      path: 'Shared files/sibling.png',
      createdByUserId: owner.id,
      deletedAt: '2026-01-03T00:00:00.000Z',
    })
    const hiddenFile = await insertFile(workspace.id, {
      name: 'hidden.png',
      parentFolderId: hiddenFolder.id,
      path: 'Hidden files/hidden.png',
      createdByUserId: owner.id,
      deletedAt: '2026-01-04T00:00:00.000Z',
    })
    const rootFile = await insertFile(workspace.id, {
      name: 'root.png',
      path: 'root.png',
      createdByUserId: owner.id,
      deletedAt: '2026-01-05T00:00:00.000Z',
    })

    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: sharedFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'full_access',
      createdByUserId: owner.id,
    })

    const access = vi.spyOn(permissions, 'requireFolderAccess')
    try {
      const trashIds = (await listTrashForUser(shared.id, workspace.id)).map(item => item.id)
      expect(access).not.toHaveBeenCalled()
      expect(trashIds).toContain(visibleFile.id)
      expect(trashIds).toContain(sibling.id)
      expect(trashIds).not.toContain(hiddenFile.id)
      expect(trashIds).not.toContain(rootFile.id)
    } finally {
      access.mockRestore()
    }
  })

  it('lets members restore trash but reserves permanent delete for owner and admin', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const admin = await insertUser({ email: `${id('admin')}@example.com` })
    const member = await insertUser({ email: `${id('member')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('member-trash') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, admin.id, 'admin')
    await insertMember(workspace.id, member.id, 'member')
    const noteForRestore = await insertNote(workspace.id, {
      name: 'Restore me',
      deletedAt: '2026-01-03T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const noteForPermanentDelete = await insertNote(workspace.id, {
      name: 'Delete me',
      deletedAt: '2026-01-04T00:00:00.000Z',
      deletedBy: owner.id,
    })
    const folderForPermanentDelete = await insertFolder(workspace.id, {
      name: 'Folder delete me',
      deletedAt: '2026-01-05T00:00:00.000Z',
      deletedBy: owner.id,
    })

    const restored = await restoreNoteForUser(member.id, noteForRestore.id, workspace.id)
    expect(restored.deletedAt).toBeNull()

    await expect(permanentlyDeleteNoteForUser(member.id, noteForPermanentDelete.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 403)
      return true
    })

    await permanentlyDeleteNoteForUser(admin.id, noteForPermanentDelete.id, workspace.id)
    await permanentlyDeleteFolderForUser(owner.id, folderForPermanentDelete.id, workspace.id)

    const deletedNote = await db.query.notes.findFirst({ where: eq(notes.id, noteForPermanentDelete.id) })
    expect(deletedNote).toBeUndefined()
  })
})
