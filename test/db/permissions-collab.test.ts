import { updateNoteContentForUser } from '@/server/workspace/note'
import * as Y from 'yjs'

import { eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'

import { db } from '@/db'
import { invalidationTargets } from '../../apps/worker/src/product/connections'
import { connectedDocuments, shares, members, notes, workspaces, folders } from '@/db/app-schema'
import { requireAgentContext } from '@/server/agents/service'
import { user } from '@/db/auth-schema'
import { readRoomEditors, roomEditors } from '@/server/collab/access'
import { getCollabSessionData } from '@/server/collab/session'
import { flushDocState, flushRoomState, setYjsRuntime } from '@/server/collab/state'
import { id, insertFolder, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'
import { createGuestKey, describeDb, setupDbTests } from './permissions-helpers'


describeDb('collab permission database integration', () => {
  setupDbTests()

  it('uses the app origin for collaboration unless a valid socket endpoint is configured', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const session = () => getCollabSessionData(owner.id, note.id)
    try {
      vi.stubEnv('BETTER_AUTH_URL', 'https://notes.example.test/')
      vi.stubEnv('COLLAB_WS_URL', undefined)
      expect((await session()).endpoint).toBe('wss://notes.example.test')
      vi.stubEnv('COLLAB_WS_URL', 'ws://127.0.0.1:1234')
      await expect(session()).rejects.toThrow('COLLAB_WS_URL')
      vi.stubEnv('COLLAB_WS_URL', 'wss://collab.example.test')
      expect((await session()).endpoint).toBe('wss://collab.example.test')
      vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:8787')
      vi.stubEnv('COLLAB_WS_URL', '')
      expect((await session()).endpoint).toBe('ws://localhost:8787')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('isolates peer lists, inherited grants and workspace membership within a single permission read', async () => {
    const alice = await insertUser()
    const bob = await insertUser()
    const a = await insertWorkspace(alice.id)
    const b = await insertWorkspace(bob.id)
    await insertMember(a.id, alice.id, 'owner')
    await insertMember(b.id, bob.id, 'member')
    const folder = await insertFolder(a.id)
    const shared = await insertNote(a.id, { parentFolderId: folder.id })
    const other = await insertNote(a.id, { name: 'Unshared' })
    const elsewhere = await insertNote(b.id)
    const grant = await insertShare({
      workspaceId: a.id, resourceType: 'folder', resourceId: folder.id, createdByUserId: alice.id,
      granteeType: 'user', granteeId: bob.id, accessLevel: 'edit',
    })
    const users = [alice.id, bob.id]
    const checks = [
      { noteId: shared.id, userIds: users },
      { noteId: other.id, userIds: users },
      { noteId: id('missing'), userIds: users },
      { noteId: elsewhere.id, userIds: users },
      { noteId: shared.id, userIds: [bob.id] },
    ]
    const owner = new Map([[alice.id, a.id]])
    const member = new Map([[bob.id, b.id]])
    expect(await readRoomEditors(checks)).toEqual([
      new Map([[alice.id, a.id], [bob.id, a.id]]), owner, new Map(), member, new Map([[bob.id, a.id]]),
    ])
    await db.delete(shares).where(eq(shares.id, grant.id))
    expect(await readRoomEditors(checks)).toEqual([owner, owner, new Map(), member, new Map()])
  })

  it('checks all peers against membership, inherited grants, locks and suspensions in one room', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const root = await insertFolder(workspace.id)
    const child = await insertFolder(workspace.id, { parentFolderId: root.id })
    const note = await insertNote(workspace.id, { parentFolderId: child.id })
    const editors = () => roomEditors(note.id, [owner.id, guest.id, guest.id, 'missing'])
    const members = new Map([[owner.id, workspace.id]])
    const both = new Map([...members, [guest.id, workspace.id] as const])
    expect(await editors()).toEqual(members)
    const common = { workspaceId: workspace.id, createdByUserId: owner.id }
    const grant = await insertShare({
      ...common, resourceType: 'folder', resourceId: root.id,
      granteeType: 'user', granteeId: guest.id, accessLevel: 'full_access',
    })
    expect(await editors()).toEqual(both)
    await db.update(shares).set({ accessLevel: 'comment' }).where(eq(shares.id, grant.id))
    expect(await editors()).toEqual(members)
    await insertShare({
      ...common, resourceType: 'note', resourceId: note.id,
      granteeType: 'public', granteeId: '*', accessLevel: 'edit',
    })
    expect(await editors()).toEqual(both)
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, guest.id))
    expect(await editors()).toEqual(members)
    await db.update(notes).set({ locked: true }).where(eq(notes.id, note.id))
    expect(await editors()).toEqual(new Map())
    await db.update(notes).set({ locked: false }).where(eq(notes.id, note.id))
    await db.update(folders).set({ deletedAt: new Date().toISOString() }).where(eq(folders.id, root.id))
    expect(await editors()).toEqual(new Map())
    await db.update(folders).set({ deletedAt: null }).where(eq(folders.id, root.id))
    expect(await editors()).toEqual(members)
    await db.update(workspaces).set({ suspendedAt: new Date().toISOString() }).where(eq(workspaces.id, workspace.id))
    expect(await editors()).toEqual(new Map())
  })

  it('requires a complete path to the note’s own workspace root, even for owners', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const other = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const foreign = await insertFolder(other.id)
    const cycle = await insertFolder(workspace.id)
    await db.update(folders).set({ parentFolderId: cycle.id }).where(eq(folders.id, cycle.id))
    const editors = () => roomEditors(note.id, [owner.id])
    expect(await editors()).toEqual(new Map([[owner.id, workspace.id]]))
    for (const parentFolderId of [foreign.id, cycle.id, id('missing')]) {
      await db.update(notes).set({ parentFolderId }).where(eq(notes.id, note.id))
      expect(await editors()).toEqual(new Map())
    }
  })

  it('saves an admitted edit after revocation but denies the next write even alongside another actor', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const grant = await insertShare({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id, createdByUserId: owner.id,
      granteeType: 'user', granteeId: guest.id, accessLevel: 'edit',
    })
    const doc = new Y.Doc()
    const now = new Date().toISOString()
    const author = { userId: guest.id, firstSeenAt: now, lastSeenAt: now }
    expect((await roomEditors(note.id, [guest.id])).has(guest.id)).toBe(true)
    doc.getText('content').insert(0, '# Note\nAccepted')
    await db.delete(shares).where(eq(shares.id, grant.id))
    expect((await roomEditors(note.id, [guest.id])).has(guest.id)).toBe(false)
    expect(await flushRoomState(note.id, doc, [author], [], {})).toMatchObject({ changed: true })
    doc.getText('content').insert(0, 'denied')
    expect(await flushDocState(note.id, doc, [{ ...author, userId: owner.id }, author])).toMatchObject({ rejected: true })
    expect((await getCollabSessionData(owner.id, note.id)).initialContent).toBe('# Note\nAccepted')
    doc.destroy()
  })

  it('only contacts connected rooms in a changed subtree, even beyond one hundred notes', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    const first = await insertNote(workspace.id)
    const outside = await insertNote(workspace.id, { name: 'Outside subtree' })
    await db.insert(connectedDocuments).values([first, outside].map(note => ({ noteId: note.id, workspaceId: workspace.id })))
    const noteIds = [first.id, ...Array.from({ length: 101 }, (_, i) => 'closed-' + i)]
    expect(await invalidationTargets({ workspaceId: workspace.id, noteIds })).toEqual([first.id])
    expect(await invalidationTargets({ workspaceId: 'elsewhere', noteIds })).toEqual([])
    expect(await invalidationTargets({ workspaceId: workspace.id, noteIds: [] })).toEqual([])
    expect((await invalidationTargets({ workspaceId: workspace.id })).sort()).toEqual([first.id, outside.id].sort())
  })

  it.each([['🙂', '😃'], ['𐀀', '𐐀']])('keeps both halves of emoji and astral characters when replacing %s with %s', async (before, after) => {
    setYjsRuntime(Y)
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { content: 'a' + before + 'b' })
    await updateNoteContentForUser(owner.id, note.id, 'a' + after + 'b', workspace.id)
    expect((await getCollabSessionData(owner.id, note.id)).initialContent).toBe('a' + after + 'b')
  })

  it('rejects a stale offline save before rewriting any live text', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { content: 'Remote' })
    await expect(updateNoteContentForUser(owner.id, note.id, 'Draft', workspace.id, 'Old'))
      .rejects.toMatchObject({ status: 409, code: 'stale_base' })
    expect((await getCollabSessionData(owner.id, note.id)).initialContent).toBe('Remote')
  })

  it('persists exactly the text covered by the actors in a live flush', async () => {
    setYjsRuntime(Y)
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { content: '# Note' })
    const doc = new Y.Doc()
    const content = doc.getText('content')
    content.insert(0, '# Note\nFirst')
    const timestamp = new Date().toISOString()
    const flush = flushDocState(note.id, doc, [{ userId: owner.id, firstSeenAt: timestamp, lastSeenAt: timestamp }])
    content.insert(content.length, ' second')
    await flush
    const saved = await getCollabSessionData(owner.id, note.id)
    expect(saved.initialContent).toBe('# Note\nFirst')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Buffer.from(saved.initialState, 'base64url'))
    expect(copy.getText('content').toString()).toBe(saved.initialContent)
    copy.destroy()
    doc.destroy()
  })

  it('keeps locked notes read-only even for users with edit access', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-locked') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Locked',
      content: '# Original',
      locked: true,
    })
    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Changed')

    await expect(getCollabSessionData(owner.id, note.id)).resolves.toMatchObject({
      locked: true,
    })

    await expect(flushDocState(note.id, doc, [{
      userId: owner.id,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    }])).resolves.toEqual({ changed: false, versionId: null, rejected: true })

    const persisted = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(persisted?.content).toBe('# Original')
  })

  it('ignores trashed siblings when deriving a unique note name', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-note-name') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Draft',
      content: '# Draft',
    })
    await insertNote(workspace.id, { name: 'Notifications' })
    await insertNote(workspace.id, {
      name: 'Notifications 1',
      deletedAt: new Date().toISOString(),
      deletedBy: owner.id,
    })
    await insertFolder(workspace.id, {
      name: 'Notifications 1',
      deletedAt: new Date().toISOString(),
      deletedBy: owner.id,
    })

    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Notifications')
    const timestamp = new Date().toISOString()

    await expect(flushDocState(note.id, doc, [{
      userId: owner.id,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    }])).resolves.toMatchObject({ changed: true })

    const persisted = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(persisted?.name).toBe('Notifications 1')
  })

  it('persists edits through an active share after the sharer leaves', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-agent-flush') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Agent flush',
      content: '# Original',
    })
    const created = await createGuestKey(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    const context = await requireAgentContext(new Request('http://agent.test', {
      headers: { authorization: `Bearer ${created.token}` },
    }))
    await db.delete(members).where(eq(members.userId, owner.id))

    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Changed by agent')
    const timestamp = new Date().toISOString()

    await expect(flushDocState(note.id, doc, [{
      kind: 'agent',
      agentId: context.agent.id,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    }])).resolves.toMatchObject({ changed: true })

    const persisted = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(persisted?.content).toBe('# Changed by agent')
  })

  it('does not persist agent-only flushes after the matching grant is revoked', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-agent-revoked') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Agent revoked',
      content: '# Original',
    })
    const created = await createGuestKey(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db.delete(shares).where(eq(shares.id, created.shareId))

    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Changed by revoked agent')
    const timestamp = new Date().toISOString()

    await expect(flushDocState(note.id, doc, [{
      kind: 'agent',
      agentId: created.agent.id,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    }])).resolves.toEqual({ changed: false, versionId: null, rejected: true })

    const persisted = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(persisted?.content).toBe('# Original')
  })

  it('does not persist spoofed agent flushes outside the agent grant scope', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-agent-spoof') })
    await insertMember(workspace.id, owner.id, 'owner')
    const grantedNote = await insertNote(workspace.id, {
      name: 'Granted',
      content: '# Granted',
    })
    const otherNote = await insertNote(workspace.id, {
      name: 'Other',
      content: '# Original',
    })
    const created = await createGuestKey(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: grantedNote.id,
    })

    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Spoofed change')
    const timestamp = new Date().toISOString()

    await expect(flushDocState(otherNote.id, doc, [{
      kind: 'agent',
      agentId: created.agent.id,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    }])).resolves.toEqual({ changed: false, versionId: null, rejected: true })

    const persisted = await db.query.notes.findFirst({ where: eq(notes.id, otherNote.id) })
    expect(persisted?.content).toBe('# Original')
  })
})
