import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { db } from '@/db'
import { apiTokens } from '@/db/auth-schema'
import { folders, notes } from '@/db/app-schema'
import { readTree, treeHead, treeScope } from '@/server/drive/tree'
import { watchCursors } from '@/server/drive/watch'
import { deleteRows, id, insertFile, insertFolder, insertMember, insertNote, insertUser, insertWorkspace, now } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('Drive notification batches', () => {
  setupDbTests()
  it('returns only the granted subtree for notes, attachments and directories', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    try {
      await insertMember(workspace.id, user.id, 'owner')
      const root = await insertFolder(workspace.id)
      const child = await insertFolder(workspace.id, { parentFolderId: root.id, name: 'Inside' })
      const sibling = await insertFolder(workspace.id, { name: 'Outside' })
      const scope = treeScope(workspace.id, root.id)
      const { cursor } = await treeHead(user.id, scope)
      const note = await insertNote(workspace.id, { parentFolderId: child.id })
      const file = await insertFile(workspace.id, { parentFolderId: child.id, createdByUserId: user.id })
      await insertNote(workspace.id, { parentFolderId: sibling.id })
      await insertFile(workspace.id, { parentFolderId: sibling.id, createdByUserId: user.id, name: 'Other.png' })
      for (const since of [undefined, cursor]) {
        const tree = await readTree(user.id, scope, since)
        expect(tree?.files.map(row => row.id)).toEqual([note.id])
        expect(tree?.media.map(row => row.id)).toEqual([file.id])
        expect(tree?.directories).toEqual([{ id: root.id, parents: [] }, { id: child.id, parents: ['Inside'] }])
      }
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [workspace.id] })
    }
  })
  it('counts distinct files before limiting a folder delta', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    try {
      await insertMember(workspace.id, user.id, 'owner')
      const folder = await insertFolder(workspace.id)
      const scope = treeScope(workspace.id, folder.id)
      const { cursor } = await treeHead(user.id, scope)
      const ids = []
      for (let i = 0; i < 258; i++) {
        const note = await insertNote(workspace.id, { name: `Note ${i}`, parentFolderId: folder.id })
        await db.update(notes).set({ content: 'Edited' }).where(eq(notes.id, note.id))
        ids.push(note.id)
      }
      const delta = await readTree(user.id, scope, cursor)
      expect(delta).toHaveProperty('base', cursor)
      expect(new Set(delta?.files.map(file => file.id))).toEqual(new Set(ids))
      for (let i = ids.length; i < 513; i++) {
        await insertNote(workspace.id, { name: `Note ${i}`, parentFolderId: folder.id })
      }
      const full = await readTree(user.id, scope, cursor)
      expect(full).not.toHaveProperty('base')
      expect(full?.files).toHaveLength(513)
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [workspace.id] })
    }
  })
  it('matches HTTP cursors and removes revoked devices without affecting peers', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    try {
      await insertMember(workspace.id, user.id, 'owner')
      const folder = await insertFolder(workspace.id)
      const devices = [treeScope(workspace.id), treeScope(workspace.id, folder.id)].map(scopes => ({
        id: id('device'), userId: user.id, scopes,
      }))
      await db.insert(apiTokens).values(devices.map(d => ({
        ...d, name: d.id, prefix: d.id, tokenHash: id('hash'), createdAt: now, updatedAt: now,
      })))
      const initial = await watchCursors(workspace.id, devices)
      for (const device of devices) {
        expect(initial.get(device.id)).toBe((await treeHead(user.id, device.scopes)).cursor)
      }
      await insertNote(workspace.id)
      const next = await watchCursors(workspace.id, devices)
      expect(next.get(devices[0].id)).not.toBe(initial.get(devices[0].id))
      expect(next.get(devices[1].id)).toBe(initial.get(devices[1].id))
      await db.update(folders).set({ deletedAt: now }).where(eq(folders.id, folder.id))
      expect((await watchCursors(workspace.id, devices)).get(devices[1].id)).toBe('trashed')
      await expect(readTree(user.id, devices[1].scopes)).rejects.toMatchObject({ status: 409 })
      await db.update(folders).set({ deletedAt: null }).where(eq(folders.id, folder.id))
      expect((await watchCursors(workspace.id, devices)).get(devices[1].id)).toBe(initial.get(devices[1].id))
      await db.update(apiTokens).set({ revokedAt: now }).where(eq(apiTokens.id, devices[1].id))
      expect([...(await watchCursors(workspace.id, devices)).keys()]).toEqual([devices[0].id])
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [workspace.id] })
    }
  })
})
