import {listNoteHistoryForUser} from '@/server/workspace/note'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { db } from '@/db'
import { members, notes,workspaces } from '@/db/app-schema'
import { getAuth } from '@/lib/auth'
import { manifest, noteStamp, treeScope } from '@/server/drive/tree'
import { createSyncApi } from '@/server/drive/sync'
import { volume } from '../../apps/server/src/storage'
import { insertMember, insertNote, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('account-backed sync', () => {
  setupDbTests()
  it('lists Drive names and UTF-8 byte sizes without downloading note bodies', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Café', content: 'é☕' })
    const tree = await manifest(owner.id, treeScope(workspace.id))
    expect(tree.files).toMatchObject([{ id: note.id, name: 'Café.md', size: 5 }])
    expect(tree.files[0]).not.toHaveProperty('content')
    expect(await noteStamp(note.id, 'é☕')).toBe(tree.files[0].updated)
    expect(await noteStamp(note.id, 'stale')).toBeUndefined()
  })

  it('acknowledges an applied live edit even when another writer advances the head before the response', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-writers-'))
    const disk = volume(root)
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    await insertMember(workspace.id, user.id, 'owner')
    const note = await insertNote(workspace.id, { content: 'Initial' })
    const file = '/files/' + note.id
    const origin = new URL(process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').origin
    const auth = getAuth()
    const session = vi.spyOn(auth.api, 'getSession')
    session.mockResolvedValue({ user, session: { userId: user.id } } as Awaited<ReturnType<typeof auth.api.getSession>>)
    const app = createSyncApi(disk, {
      liveText: async () => undefined,
      async rewrite(input) {
        expect(input.expectedContent).toBe('Initial')
        await db.update(notes).set({ content: 'Local + peer' }).where(eq(notes.id, note.id))
        return { status: 'applied' }
      },
    })
    try {
      await app.request(file + '/head')
      const edit = () => app.request(file + '/operations', {
        method: 'POST', headers: { origin }, body: JSON.stringify({ op: 'save', base: 1, action: 'edit', text: 'Local' }),
      })
      expect(await (await edit()).json()).toEqual({ rev: 2 })
      expect(await (await app.request(file + '/history/2')).json()).toMatchObject({ text: 'Local' })
      expect(await (await app.request(file + '/head')).json()).toMatchObject({ rev: 3, text: 'Local + peer' })
      expect(await (await edit()).json()).toEqual({ rev: 2 })
    } finally {
      session.mockRestore()
      disk.close()
      rmSync(root, { recursive: true })
    }
  })

  it('binds a device to one note and rechecks workspace and device access on replay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'classy-device-'))
    const disk = volume(root)
    const app = createSyncApi(disk, { liveText: async () => undefined })
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    await insertMember(workspace.id, user.id, 'owner')
    const note = await insertNote(workspace.id, { content: '# Memo\n\nfirst' })
    const file = '/files/' + note.id
    const auth=getAuth()
    const session = vi.spyOn(auth.api, 'getSession')
    session.mockResolvedValue({ user, session: { userId: user.id } } as Awaited<ReturnType<typeof auth.api.getSession>>)
    const origin = new URL(process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').origin
    try {
      const issue = (origin: string) => app.request(file + '/devices', {
        method: 'POST', headers: { origin }, body: JSON.stringify({ name: 'Mac' }),
      })
      expect((await issue('https://wrong.invalid')).status).toBe(403)
      const response = await issue(origin)
      expect(response.status).toBe(201)
      const device = await response.json() as { token: string, id: string }
      const headers = { authorization: 'Bearer ' + device.token }
      expect((await app.request('/files/other/head', { headers })).status).toBe(403)
      const head = () => app.request(file + '/head', { headers })
      expect(await (await head()).json()).toMatchObject({ text: note.content, rev: 1 })
      const treeDevice = await app.request('/trees/' + workspace.id + '/devices', {
        method: 'POST', headers: { origin }, body: JSON.stringify({ name: 'Drive' }),
      })
      const { token, id: treeId } = await treeDevice.json() as { token: string, id: string }
      const check = () => app.request('/tree?check=access', { headers: { authorization: 'Bearer ' + token } })
      const create = (text: string, recover = true, path = 'Draft.md', op = 'request-id') => app.request('/tree/notes' + (recover ? '?recover=1' : ''), {
        method: 'POST', headers: { authorization: 'Bearer ' + token },
        body: JSON.stringify({ op, parent: null, path, text }),
      })
      const created = await create('first\r\n')
      expect(created.status).toBe(201)
      const receipt = await created.json() as { id: string }
      expect(receipt).toMatchObject({ id: expect.any(String), updated: expect.any(String), size: 7 })
      expect(await (await create('edited')).json()).toEqual(receipt)
      expect((await create('other', true, 'Draft.md', 'another-request')).status).toBe(409)
      expect((await create('edited', false)).status).toBe(409)
      expect((await create('edited', true, 'other.md')).status).toBe(409)
      await db.update(notes).set({ name: 'Moved' }).where(eq(notes.id, receipt.id))
      expect((await create('first\r\n')).status).toBe(409)
      expect((await create('first\r\n', false)).status).toBe(409)
      expect((await create('first\r\n', true, 'Draft.md', 'replacement')).status).toBe(201)
      const allowSync=(localSync:boolean)=>db.update(workspaces).set({config:{localSync}}).where(eq(workspaces.id,workspace.id))
      await allowSync(false)
      expect((await head()).status).toBe(403)
      expect((await check()).status).toBe(403)
      await allowSync(true)
      expect((await check()).status).toBe(204)
      expect((await app.request('/devices/' + treeId, { method: 'DELETE', headers: { origin } })).status).toBe(204)
      expect((await check()).status).toBe(401)
      const text = note.content + ' and second'
      const edit = () => app.request(file + '/operations', {
        method: 'POST', headers, body: JSON.stringify({ op: 'save', base: 1, action: 'edit', text }),
      })
      expect(await (await edit()).json()).toEqual({ rev: 2 })
      expect(await (await edit()).json()).toEqual({ rev: 2 })
      expect(await db.query.notes.findFirst({ where: eq(notes.id, note.id) })).toMatchObject({ content: text })
      const expected = (await manifest(user.id, treeScope(workspace.id))).files.find(file => file.id === note.id)?.updated
      for (const route of ['/head', '/history/2']) {
        const response = await app.request(file + route + '?stamp=1', { headers })
        expect(await response.json()).toMatchObject({ text, updated: expected, rev: 2 })
      }
      const previous = await app.request(file + '/history/1?stamp=1', { headers })
      expect(await previous.json()).not.toHaveProperty('updated')
      const history=await listNoteHistoryForUser(user.id,note.id,workspace.id)
      expect(history[0].actors).toContainEqual(expect.objectContaining({name:user.name+' via Desktop'}))
      await db.delete(members).where(eq(members.workspaceId, workspace.id))
      expect((await edit()).status).toBe(404)
      await insertMember(workspace.id, user.id, 'owner')
      expect((await head()).status).toBe(200)
      expect((await app.request('/devices/' + device.id, { method: 'DELETE', headers: { origin } })).status).toBe(204)
      expect((await head()).status).toBe(401)
    } finally {
      session.mockRestore()
      disk.close()
      rmSync(root, { recursive: true })
    }
  })
})
