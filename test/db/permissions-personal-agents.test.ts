import {listWorkspaceConnections,setConnectionBlock} from '@/server/workspace/connections'
import { and, eq } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { resolveYjsTextRange } from '@/lib/editor/yjs-anchors'
import * as rooms from '@/server/collab/invalidation'
import { loadOrCreateDocState, flushDocState } from '@/server/collab/state'
import { userVersionActor } from '@/server/workspace/history'
import { db } from '@/db'
import { workspaceConnections, workspaces, agentTokens, agents, members, shares, noteVersionActors } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { updateConnection, createPersonalAgentForUser, requireAgentContext, requireAgentNoteAccess, revokePersonalAgentForUser } from '@/server/agents/service'
import { json, requireSession, withApiHandler } from '@/server/api'
import { applyAgentEdits, applyAgentOps, getAgentNoteSnapshot, getAgentNoteState, listAgentResources, searchAgentResources } from '@/server/agents/api'
import { listNoteHistoryForUser, createNoteForUser } from '@/server/workspace/note'
import { id, insertFolder, insertMember, insertNote, insertShare, insertUser, insertWorkspace, now } from './helpers'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'

function request(token: string, workspaceId: string) {
  return new Request(`http://agent.test/api/agent/resources?workspaceId=${workspaceId}`, { headers: { authorization: `Bearer ${token}` } })
}

describeDb('personal agent permissions', () => {
  setupDbTests()

  async function editable(content: string) {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id)
    const note = await insertNote(workspace.id, { content })
    const key = await createPersonalAgentForUser(owner.id, { name: 'Editor', expiresInDays: 1 })
    const context = await requireAgentContext(request(key.token, workspace.id))
    const snapshot = () => getAgentNoteSnapshot(context, note.id)
    const initial = await snapshot()
    const edit = (operations: Parameters<typeof applyAgentEdits>[2]['operations']) =>
      applyAgentEdits(context, note.id, { baseToken: initial.mutationBase.token, operations })
    return { owner, workspace, context, note, edit, snapshot, refs: initial.blocks.map(block => block.ref) }
  }

  it('returns the same live mutation base when checking a listing timestamp', async () => {
    const { context, note, snapshot } = await editable('Saved')
    const active = vi.spyOn(rooms, 'readActiveCollabDocContent').mockResolvedValue({ status: 'active', content: 'Live' })
    try {
      const current = await snapshot()
      expect(current.markdown).toBe('Live')
      expect(await getAgentNoteSnapshot(context, note.id, note.updatedAt)).toMatchObject({
        markdown: current.markdown, blocks: current.blocks, mutationBase: { token: current.mutationBase.token },
      })
      await expect(getAgentNoteSnapshot(context, note.id, 'earlier')).rejects.toMatchObject({ status: 409 })
    } finally {
      active.mockRestore()
    }
  })

  it('uses the strongest applicable grant for both listings and individual notes', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const folder = await insertFolder(workspace.id)
    const note = await insertNote(workspace.id, { parentFolderId: folder.id })
    const target = { workspaceId: workspace.id, granteeType: 'user' as const, granteeId: guest.id, createdByUserId: owner.id }
    await insertShare({ ...target, resourceType: 'folder', resourceId: folder.id, accessLevel: 'view' })
    await insertShare({ ...target, resourceType: 'note', resourceId: note.id, accessLevel: 'edit' })
    const key = await createPersonalAgentForUser(guest.id, { name: 'Editor', expiresInDays: 1 })
    const context = await requireAgentContext(request(key.token, workspace.id))
    for (const grants of [context.grants, [...context.grants].reverse()]) {
      const session = { ...context, grants }
      expect((await listAgentResources(session, { type: 'note' })).resources).toMatchObject([{ id: note.id, role: 'edit' }])
      expect((await getAgentNoteState(session, note.id, [])).permissions).toMatchObject({ role: 'edit', canEdit: true })
    }
  })

  it('searches the full saved text, returns a bounded excerpt and filters grants before the limit', async () => {
    const owner = await insertUser()
    const guest = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const content = 'A'.repeat(350) + ' Deadline 50%_Today ' + 'Z'.repeat(300)
    await insertNote(workspace.id, { name: 'Private', content })
    const folder = await insertFolder(workspace.id)
    const note = await insertNote(workspace.id, { name: 'Report', content, parentFolderId: folder.id })
    await insertShare({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id,
      granteeType: 'user', granteeId: guest.id, accessLevel: 'view', createdByUserId: owner.id,
    })
    const key = await createPersonalAgentForUser(guest.id, { name: 'Reader', expiresInDays: 1 })
    const context = await requireAgentContext(request(key.token, workspace.id))
    const { results } = await searchAgentResources(context, { q: 'deadline 50%_today', limit: 1 })
    expect((await getAgentNoteState(context, note.id, [])).note.parentFolderId).toBeNull()
    expect(results).toMatchObject([{ id: note.id, parentFolderId: null, snippet: expect.stringContaining('Deadline 50%_Today') }])
    expect(results[0]).not.toHaveProperty('content')
    expect(results[0].type === 'note' && results[0].snippet.length).toBe(180)
    expect((await searchAgentResources(context, { q: 'private' })).results).toEqual([])
    expect((await searchAgentResources(context, { q: '50%_Z' })).results).toEqual([])
    expect((await searchAgentResources(context, { q: 'report' })).results).toMatchObject([{ id: note.id }])
    expect((await searchAgentResources(context, { q: 'Z'.repeat(220) })).results).toMatchObject([{ id: note.id }])
  })

  it.each([false, true])('anchors live comments only to the reviewed Yjs text (racing edit %s)', async (race) => {
    const { note, owner, context, snapshot } = await editable('Saved')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, await loadOrCreateDocState(note.id))
    const text = doc.getText('content')
    text.insert(text.length, ' and live')
    const active = vi.spyOn(rooms, 'readActiveCollabDocContent').mockImplementation(async () =>
      ({ status: 'active', content: text.toString() }))
    const checkpoint = vi.spyOn(rooms, 'checkpointCollabNotes').mockImplementation(async () => {
      if (race) text.insert(0, 'Another change. ')
      await flushDocState(note.id, doc, [userVersionActor(owner.id, now)])
    })
    try {
      const state = await snapshot()
      const add = applyAgentOps(context, note.id, {
        baseToken: state.mutationBase.token,
        operations: [{ type: 'comment.add', anchor: { quote: 'live' }, text: 'Check this' }],
      })
      if (race) {
        await expect(add).rejects.toMatchObject({ status: 409, code: 'stale_base' })
        expect((await getAgentNoteState(context, note.id, [])).marks).toEqual([])
      } else {
        const { mutationBase } = await add
        const { marks } = await getAgentNoteState(context, note.id, [])
        expect(mutationBase.token).toBe((await snapshot()).mutationBase.token)
        expect(marks).toHaveLength(1)
        expect(resolveYjsTextRange(doc, text, marks[0].anchorStart, marks[0].anchorEnd)).toEqual({ from: 10, to: 14 })
      }
      expect(checkpoint).toHaveBeenCalledExactlyOnceWith(note.workspaceId, [note.id])
    } finally {
      active.mockRestore()
      checkpoint.mockRestore()
      doc.destroy()
    }
  })

  it('distinguishes stale snapshot refs from invalid ones for both edits and comments', async () => {
    const { note, context, edit, snapshot, refs } = await editable('A\n\nB')
    await edit([{ op: 'replace_block', ref: refs[1], block: { markdown: 'C' } }])
    const { mutationBase } = await snapshot()
    for (const [ref, status, code] of [
      [refs[0], 409, 'stale_block_ref'],
      ['blk_invalid', 400, 'invalid_ref'],
    ] as const) {
      await expect(applyAgentEdits(context, note.id, {
        baseToken: mutationBase.token, operations: [{ op: 'delete_block', ref }],
      })).rejects.toMatchObject({ status, code })
      await expect(applyAgentOps(context, note.id, {
        baseToken: mutationBase.token,
        operations: [{ type: 'comment.add', anchor: { blockRef: ref, quote: 'A' }, text: 'Check' }],
      })).rejects.toMatchObject({ status, code })
    }
    expect((await snapshot()).markdown).toBe('A\n\nC')
  })

  it('rejects overlapping comment matches unless context identifies one', async () => {
    const { note, context, snapshot } = await editable('ababa')
    const { mutationBase } = await snapshot()
    const add = (prefix?: string) => applyAgentOps(context, note.id, {
      baseToken: mutationBase.token,
      operations: [{ type: 'comment.add', anchor: { quote: 'aba', prefix }, text: 'Check' }],
    })
    await expect(add()).rejects.toMatchObject({ status: 409, code: 'ambiguous_match' })
    expect((await add('ab')).selection).toEqual({ anchor: 2, head: 5 })
  })

  it('supports the documented replace and insert sequence on a single snapshot ref', async () => {
    const { edit, snapshot, refs } = await editable('Heading\n\nOld')
    await edit([
      { op: 'replace_block', ref: refs[1], block: { markdown: 'Final text.' } },
      { op: 'insert_after', ref: refs[1], blocks: [{ markdown: '## Next steps' }] },
    ])
    expect((await snapshot()).markdown).toBe('Heading\n\nFinal text.\n\n## Next steps')
  })

  it('preserves untouched refs and CRLF separators when mixing document and block edits', async () => {
    const { edit, snapshot, refs } = await editable('A\r\n\r\nB\r\n\r\nC')
    await edit([
      { op: 'find_replace_in_doc', oldText: 'A', newText: 'Start' },
      { op: 'insert_after', ref: refs[1], blocks: [{ markdown: 'New' }] },
    ])
    expect((await snapshot()).markdown).toBe('Start\r\n\r\nB\r\n\r\nNew\r\n\r\nC')
  })

  it('returns the selection in final coordinates after an earlier insertion', async () => {
    const { edit, refs } = await editable('A\n\nB')
    const { selection } = await edit([
      { op: 'replace_block', ref: refs[1], block: { markdown: 'End' } },
      { op: 'insert_before', ref: refs[0], blocks: [{ markdown: 'New' }] },
    ])
    expect(selection).toEqual({ anchor: 0, head: 'New\n\nA\n\nEnd'.length })
  })

  it('rejects a removed ref without partially publishing the batch', async () => {
    const { edit, snapshot, refs } = await editable('A\n\nB')
    await expect(edit([
      { op: 'delete_block', ref: refs[1] },
      { op: 'insert_before', ref: refs[1], blocks: [{ markdown: 'New' }] },
    ])).rejects.toMatchObject({ code: 'stale_block_ref' })
    expect((await snapshot()).markdown).toBe('A\n\nB')
  })

  it('preserves untouched whitespace and literal replacement text in mixed edits', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id)
    const note = await insertNote(workspace.id, { content: 'one\n\n\n\ntwo\n\nthree\n' })
    const key = await createPersonalAgentForUser(owner.id, { name: 'Editor', expiresInDays: 1 })
    const context = await requireAgentContext(request(key.token, workspace.id))
    const initial = await getAgentNoteSnapshot(context, note.id)
    await applyAgentEdits(context, note.id, {
      baseToken: initial.mutationBase.token,
      operations: [
        { op: 'replace_block', ref: initial.blocks[1].ref, block: { markdown: 'second' } },
        { op: 'find_replace_in_doc', oldText: 'three', newText: '$&' },
      ],
    })
    expect((await getAgentNoteSnapshot(context, note.id)).markdown).toBe('one\n\n\n\nsecond\n\n$&\n')
    await revokePersonalAgentForUser(owner.id, key.agent.id)
    const history = await listNoteHistoryForUser(owner.id, note.id, workspace.id)
    expect(history[0].actors).toContainEqual(
      expect.objectContaining({ name: owner.name + ' via API key', kind: 'agent' }),
    )
  })

  it('hides another member’s unused credentials while keeping pre-use blocks reversible', async () => {
    const admin = await insertUser()
    const member = await insertUser()
    const workspace = await insertWorkspace(admin.id)
    await insertMember(workspace.id, admin.id, 'owner')
    await insertMember(workspace.id, member.id, 'member')
    const key = await createPersonalAgentForUser(member.id, { name: 'Private script', expiresInDays: 7 })
    const list = () => listWorkspaceConnections(admin.id, workspace.id)
    expect(await list()).toEqual([])
    await db.insert(workspaceConnections).values({
      workspaceId: workspace.id, agentId: key.agent.id, blockedBy: admin.id, blockedAt: new Date().toISOString(),
    })
    expect(await list()).toMatchObject([{ name: 'Personal API keys', blocked: true }])
    await setConnectionBlock(admin.id, workspace.id, { id: key.agent.id, blocked: false })
    expect(await list()).toEqual([])
    await requireAgentContext(request(key.token, workspace.id))
    expect(await list()).toMatchObject([{ name: 'Personal API keys', blocked: false }])
  })

  it('reports use and blocks a key only in the managed workspace', async () => {
    const owner = await insertUser()
    const first = await insertWorkspace(owner.id)
    const second = await insertWorkspace(owner.id)
    await insertMember(first.id, owner.id, 'owner')
    await insertMember(second.id, owner.id, 'member')
    const key = await createPersonalAgentForUser(owner.id, { name: 'Integration', expiresInDays: 7 })
    const context = (id: string) => requireAgentContext(request(key.token, id))
    const list = () => listWorkspaceConnections(owner.id, first.id)
    expect(await list()).toEqual([])
    await context(second.id)
    expect(await list()).toEqual([])
    await expect(setConnectionBlock(owner.id, first.id, { id: key.agent.id, blocked: true }))
      .rejects.toMatchObject({ status: 404 })
    await expect(listWorkspaceConnections(owner.id, second.id)).rejects.toMatchObject({ status: 403 })
    await context(first.id)
    expect(await list()).toMatchObject([{ lastUsedAt: expect.any(String) }])
    const block = (blocked: boolean) => setConnectionBlock(owner.id, first.id, { id: key.agent.id, blocked })
    await block(true)
    await expect(context(first.id)).rejects.toMatchObject({ status: 404 })
    await context(second.id)
    expect(await list()).toMatchObject([{ blocked: true, access: 'disabled' }])
    await block(false)
    await context(first.id)
    await block(true)
    await db.update(agentTokens).set({ expiresAt: new Date(0).toISOString() }).where(eq(agentTokens.agentId, key.agent.id))
    expect(await list()).toMatchObject([{ blocked: true }])
    await block(false)
    expect(await list()).toEqual([])
  })

  it('intersects current memberships, selected workspaces, and workspace policy on every request', async () => {
    const owner = await insertUser()
    const first = await insertWorkspace(owner.id)
    await insertMember(first.id, owner.id)
    const key = await createPersonalAgentForUser(owner.id, {
      name: 'Server',
      expiresInDays: 7,
      access: 'edit',
      selectedWorkspaces: [first.id],
    })
    const second = await insertWorkspace(owner.id)
    await expect(
      updateConnection(owner.id, key.agent.id, { access: 'edit', selectedWorkspaces: [second.id] }),
    ).rejects.toMatchObject({ status: 400 })
    await updateConnection(owner.id, key.agent.id, { access: 'edit', selectedWorkspaces: null })
    await insertMember(second.id, owner.id)
    const context = () => requireAgentContext(request(key.token, second.id))
    const note = await insertNote(second.id)
    expect((await requireAgentNoteAccess(await context(), note.id, 'edit')).grant.role).toBe('edit')
    await db
      .update(workspaces)
      .set({ config: { integrations: 'view' } })
      .where(eq(workspaces.id, second.id))
    await expect(requireAgentNoteAccess(await context(), note.id, 'edit')).rejects.toMatchObject({ status: 404 })
    await db
      .update(workspaces)
      .set({ config: { integrations: 'disabled' } })
      .where(eq(workspaces.id, second.id))
    await expect(context()).rejects.toMatchObject({ status: 404 })
  })

  it('tracks a file action in the workspace in its route even when discovery selected another one', async () => {
    const owner = await insertUser()
    const first = await insertWorkspace(owner.id)
    const second = await insertWorkspace(owner.id)
    await insertMember(first.id, owner.id)
    await insertMember(second.id, owner.id)
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    const url = 'http://agent.test/api/workspaces/' + second.id + '/files/reserve?workspaceId=' + first.id
    const context = await requireAgentContext(new Request(url, {
      headers: { authorization: 'Bearer ' + created.token, 'X-Workspace-Id': first.id },
    }))
    expect(context.agent.workspaceId).toBe(second.id)
    const usage = await db.query.workspaceConnections.findMany({ where: eq(workspaceConnections.agentId, created.agent.id) })
    expect(usage.map(row => row.workspaceId)).toEqual([second.id])
  })

  it.each(['agent/notes/%xx', 'workspaces/%xx/files/reserve'])('returns a client error for a malformed resource route %s', async route => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id)
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    const req = new Request('http://agent.test/api/' + route, {
      headers: { authorization: 'Bearer ' + created.token },
    })
    await expect(requireAgentContext(req)).rejects.toMatchObject({ status: 400 })
    const usage = await db.query.workspaceConnections.findMany({ where: eq(workspaceConnections.agentId, created.agent.id) })
    expect(usage).toHaveLength(0)
  })

  it('inherits current memberships across workspaces without persisting grants', async () => {
    const owner = await insertUser()
    const first = await insertWorkspace(owner.id)
    const second = await insertWorkspace(owner.id)
    await insertMember(first.id, owner.id)
    await insertMember(second.id, owner.id)
    const note = await insertNote(second.id)
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal Claude', expiresInDays: 7 })
    const row = await db.query.agents.findFirst({ where: eq(agents.id, created.agent.id) })
    expect(row?.ownerUserId).toBe(owner.id)
    const context = await requireAgentContext(request(created.token, second.id))
    expect((await requireAgentNoteAccess(context, note.id, 'edit')).grant.role).toBe('edit')
    await expect(requireAgentNoteAccess(context, note.id, 'full_access')).rejects.toMatchObject({ status: 404 })
    await db.delete(members).where(and(eq(members.workspaceId, second.id), eq(members.userId, owner.id)))
    await expect(requireAgentContext(request(created.token, second.id))).rejects.toSatisfy((error) => { expectApiError(error, 404); return true })
    expect((await requireAgentContext(request(created.token, first.id))).agent.workspaceId).toBe(first.id)
  })

  it('tracks document share changes and denies unrelated documents', async () => {
    const owner = await insertUser()
    const creator = await insertUser()
    const workspace = await insertWorkspace(creator.id)
    const allowed = await insertNote(workspace.id, { name: 'Allowed' })
    const hidden = await insertNote(workspace.id, { name: 'Hidden' })
    const shareId = id('share')
    await db.insert(shares).values({ id: shareId, workspaceId: workspace.id, resourceType: 'note', resourceId: allowed.id,
      granteeType: 'user', granteeId: owner.id, accessLevel: 'view', createdByUserId: creator.id, createdAt: now, updatedAt: now })
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    let context = await requireAgentContext(request(created.token, workspace.id))
    await requireAgentNoteAccess(context, allowed.id, 'view')
    await expect(requireAgentNoteAccess(context, allowed.id, 'edit')).rejects.toSatisfy((error) => { expectApiError(error, 404); return true })
    await expect(requireAgentNoteAccess(context, hidden.id, 'view')).rejects.toSatisfy((error) => { expectApiError(error, 404); return true })
    await db.update(shares).set({ accessLevel: 'edit' }).where(eq(shares.id, shareId))
    context = await requireAgentContext(request(created.token, workspace.id))
    await requireAgentNoteAccess(context, allowed.id, 'edit')
    await db.delete(shares).where(eq(shares.id, shareId))
    await expect(requireAgentContext(request(created.token, workspace.id))).rejects.toSatisfy((error) => { expectApiError(error, 404); return true })
  })

  it('only lets the owner disconnect an agent and rejects revoked credentials', async () => {
    const owner = await insertUser()
    const other = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id)
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    await expect(revokePersonalAgentForUser(other.id, created.agent.id)).rejects.toSatisfy((error) => { expectApiError(error, 404); return true })
    await revokePersonalAgentForUser(owner.id, created.agent.id)
    await expect(requireAgentContext(request(created.token, workspace.id))).rejects.toSatisfy((error) => { expectApiError(error, 401); return true })
  })

  it('rejects credentials when the owner is suspended', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id)
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, owner.id))
    await expect(requireAgentContext(request(created.token, workspace.id))).rejects.toSatisfy((error) => { expectApiError(error, 403); return true })
  })

  it('rejects personal credentials on browser APIs without creating notes', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const created = await createPersonalAgentForUser(owner.id, { name: 'Personal agent', expiresInDays: 7 })
    const incoming = request(created.token, workspace.id)
    const handler = withApiHandler(async ({ request }) => {
      const session = await requireSession(request.headers)
      expect(session.user.id).toBe(owner.id)
      return json(await createNoteForUser(session.user.id, null, workspace.id))
    })
    const response = await handler({ request: incoming })
    expect(response.status).toBe(403)
    expect(await db.query.noteVersionActors.findFirst({ where: eq(noteVersionActors.agentId, created.agent.id) })).toBeUndefined()
  })

  it('keeps a personal key usable across shares when one is removed', async () => {
    const guest = await insertUser()
    const share = async () => {
      const owner = await insertUser()
      const workspace = await insertWorkspace(owner.id)
      const note = await insertNote(workspace.id)
      const shareId = id('share')
      await db.insert(shares).values({
        id: shareId, workspaceId: workspace.id, resourceType: 'note', resourceId: note.id,
        granteeType: 'user', granteeId: guest.id, accessLevel: 'edit',
        createdByUserId: owner.id, createdAt: now, updatedAt: now,
      })
      return { workspace, note, shareId }
    }
    const first = await share()
    const second = await share()
    const key = await createPersonalAgentForUser(guest.id, { name: 'Personal', expiresInDays: 7 })
    const access = async (item: typeof first) => {
      const context = await requireAgentContext(request(key.token, item.workspace.id))
      return requireAgentNoteAccess(context, item.note.id, 'edit')
    }
    await access(first)
    await access(second)
    await db.delete(shares).where(eq(shares.id, first.shareId))
    await expect(access(first)).rejects.toMatchObject({ status: 404 })
    await access(second)
  })
})
