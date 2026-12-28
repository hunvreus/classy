import { and, eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import * as Y from 'yjs'

import { deployment } from '@/server/deployment'
import { db } from '@/db'
import { shares, agents, agentTokens, commentMessages, commentThreads, files, folders, members, notes, noteVersionActors, noteVersions } from '@/db/app-schema'
import { resolveYjsTextRange } from '@/lib/editor/yjs-anchors'
import { applyAgentEdits, applyAgentOps, createAgentFolder, createAgentNote, getAgentMe, getAgentNote, getAgentNoteState, listAgentResources } from '@/server/agents/api'
import { listAgentNoteEvents } from '@/server/agents/events'
import { loadOrCreateDocState } from '@/server/collab/state'
import {
  moveFileForAgent,
  renameFileForAgent,
  reserveFileForAgent,
  resolveFileHrefForAgent,
  uploadReservedFileForAgent,
} from '@/server/files/service'
import {
  AGENT_RATE_LIMIT_MAX,
  createPersonalAgentForUser,
  checkAgentRateLimit,
  recheckAgentStream,
  requireAgentContext,
  requireAgentFileAccess,
  requireAgentNoteAccess,
  resetAgentRateLimitsForTest,
  revokePersonalAgentForUser,
  updateConnection,
} from '@/server/agents/service'
import { reindexNoteRefs } from '@/server/refs/service'
import { commitCheckpoint } from '@/server/collab/checkpoint'
import { listNoteHistoryForUser } from '@/server/workspace/note'
import {
  id,
  insertFile,
  insertFolder,
  insertMember,
  insertNote,
  insertUser,
  insertWorkspace,
} from './helpers'
import { createGuestKey, describeDb, expectApiError, setupDbTests } from './permissions-helpers'

describeDb('agent permission boundaries', () => {
  setupDbTests()

  it('edits a personal connection while preserving its owner and revoked checks', async () => {
    const owner = await insertUser()
    const stranger = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const { agent } = await personalEditor(owner.id, workspace.id)
    const settings = { access: 'view' as const, selectedWorkspaces: null }
    await expect(updateConnection(stranger.id, agent.id, settings)).rejects.toMatchObject({ status: 404 })
    await expect(updateConnection(owner.id, agent.id, settings)).resolves.toEqual({ id: agent.id })
    await revokePersonalAgentForUser(owner.id, agent.id)
    await expect(updateConnection(owner.id, agent.id, settings)).rejects.toMatchObject({ status: 404 })
  })

  it('records workspace usage when a deployment checks agent capacity', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const original = deployment.checkCapacity
    try {
      deployment.checkCapacity = async () => {}
      await expect(personalEditor(owner.id, workspace.id)).resolves.toMatchObject({
        agent: { workspaceId: workspace.id },
      })
    } finally {
      deployment.checkCapacity = original
    }
  })

  it('rechecks live streams without charging for server events and stops on token revocation', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Stream' })
    const context = await personalEditor(owner.id, workspace.id)
    try {
      for (let i = 1; i < AGENT_RATE_LIMIT_MAX; i++) checkAgentRateLimit(context.token.id)
      await recheckAgentStream(context, note.id)
      await db.update(agentTokens).set({ revokedAt: new Date().toISOString() }).where(eq(agentTokens.id, context.token.id))
      await expect(recheckAgentStream(context, note.id)).rejects.toMatchObject({ status: 401 })
    } finally {
      resetAgentRateLimitsForTest()
    }
  })

  it('enforces rate limits through agent authentication', async () => {
    resetAgentRateLimitsForTest()
    try {
      const owner = await insertUser({ email: `${id('owner')}@example.com` })
      const workspace = await insertWorkspace(owner.id, { handle: id('agent-auth-rate-limit') })
      await insertMember(workspace.id, owner.id, 'owner')
      const note = await insertNote(workspace.id, { name: 'Granted' })
      const created = await createGuestKey(owner.id, workspace.id, {
        name: 'Rate limited auth',
        role: 'view',
        scopeType: 'note',
        scopeId: note.id,
      })
      const tokenRow = await db.query.agentTokens.findFirst({ where: eq(agentTokens.agentId, created.agent.id) })
      expect(tokenRow).toBeDefined()

      for (let i = 0; i < AGENT_RATE_LIMIT_MAX; i += 1) {
        checkAgentRateLimit(tokenRow!.id)
      }

      await expect(agentContextForToken(created.token)).rejects.toSatisfy((error) => {
        expectApiError(error, 429)
        const retryAfter = Number((error as { headers?: Record<string, string> }).headers?.['Retry-After'])
        expect(Number.isInteger(retryAfter)).toBe(true)
        expect(retryAfter).toBeGreaterThan(0)
        expect(retryAfter).toBeLessThanOrEqual(60)
        return true
      })
    } finally {
      resetAgentRateLimitsForTest()
    }
  })

  it('authenticates active tokens, updates last-used time, and rejects invalid credentials', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-auth') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Granted' })
    const created = await createGuestKey(owner.id, workspace.id, {
      name: 'Auth token',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })

    await expect(requireAgentContext(new Request('http://agent.test'))).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })
    await expect(agentContextForToken('not-a-classy-agent-token')).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })
    await expect(agentContextForToken('clsy_agt_unknown')).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })

    const context = await agentContextForToken(created.token)
    expect(context.agent.id).toBe(created.agent.id)
    expect(context.grants).toHaveLength(1)

    const tokenRow = await db.query.agentTokens.findFirst({ where: eq(agentTokens.agentId, created.agent.id) })
    expect(tokenRow?.lastUsedAt).toEqual(expect.any(String))
  })

  it('rejects expired tokens, revoked tokens, revoked agents, and revoked grants', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-credential-lifecycle') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Granted' })

    const expired = await createGuestKey(owner.id, workspace.id, {
      name: 'Expired token',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .update(agentTokens)
      .set({ expiresAt: new Date(Date.now() - 1_000).toISOString() })
      .where(eq(agentTokens.agentId, expired.agent.id))
    await expect(agentContextForToken(expired.token)).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })

    const revokedToken = await createGuestKey(owner.id, workspace.id, {
      name: 'Revoked token',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .update(agentTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(eq(agentTokens.agentId, revokedToken.agent.id))
    await expect(agentContextForToken(revokedToken.token)).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })

    const revokedAgent = await createGuestKey(owner.id, workspace.id, {
      name: 'Revoked agent',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .update(agents)
      .set({ revokedAt: new Date().toISOString() })
      .where(eq(agents.id, revokedAgent.agent.id))
    await expect(agentContextForToken(revokedAgent.token)).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })

    const revokedGrant = await createGuestKey(owner.id, workspace.id, {
      name: 'Revoked grant',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .delete(shares).where(eq(shares.id, revokedGrant.shareId))
    await expect(agentContextForToken(revokedGrant.token)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('allows direct note grants at role level and denies stronger roles', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Granted' })

    const { context, created } = await createAgentContext(owner.id, workspace.id, {
      name: 'Note reader',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })

    expect(created.agent.ownerUserId).toBe(created.guest.id)
    const me = await getAgentMe(context)
    expect(me.agent).toMatchObject({
      id: context.agent.id,
      workspaceId: workspace.id,
    })
    expect(Object.hasOwn(me.agent, 'createdByUserId')).toBe(false)
    await expect(requireAgentNoteAccess(context, note.id, 'view')).resolves.toMatchObject({
      note: { id: note.id },
    })
    await expect(requireAgentNoteAccess(context, note.id, 'comment')).resolves.toMatchObject({
      note: { id: note.id },
    })
    await expect(requireAgentNoteAccess(context, note.id, 'edit')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('projects note-scoped agent resources without exposing hidden parents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-projection') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, { name: 'Secret Clients' })
    const hiddenParent = await insertFolder(workspace.id, {
      name: 'Acme Confidential',
      parentFolderId: hiddenRoot.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Shared with agent',
      parentFolderId: hiddenParent.id,
      content: '# Shared with agent',
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Note scoped',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })

    const [agentNote, state, resources] = await Promise.all([
      getAgentNote(context, note.id),
      getAgentNoteState(context, note.id, []),
      listAgentResources(context, { type: 'note' }),
    ])

    expect(agentNote.note).toMatchObject({
      id: note.id,
      parentFolderId: null,
    })
    expect(state.note).toMatchObject({
      id: note.id,
      parentFolderId: null,
    })
    expect(resources.resources).toEqual([
      expect.objectContaining({
        id: note.id,
        parentFolderId: null,
        type: 'note',
      }),
    ])

    const projected = JSON.stringify({ agentNote, resources, state })
    expect(projected).not.toContain(hiddenRoot.id)
    expect(projected).not.toContain(hiddenParent.id)
    expect(projected).not.toContain('Secret Clients')
    expect(projected).not.toContain('Acme Confidential')
  })

  it('inherits folder grants for descendant notes and files only', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-folder') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Granted' })
    const childFolder = await insertFolder(workspace.id, {
      name: 'Child',
      parentFolderId: folder.id,
    })
    const siblingFolder = await insertFolder(workspace.id, { name: 'Sibling' })
    const childNote = await insertNote(workspace.id, {
      name: 'Child note',
      parentFolderId: childFolder.id,
    })
    const siblingNote = await insertNote(workspace.id, {
      name: 'Sibling note',
      parentFolderId: siblingFolder.id,
    })
    const childFile = await insertFile(workspace.id, {
      name: 'child.png',
      path: 'Granted/Child/child.png',
      parentFolderId: childFolder.id,
      createdByUserId: owner.id,
    })
    const siblingFile = await insertFile(workspace.id, {
      name: 'sibling.png',
      path: 'Sibling/sibling.png',
      parentFolderId: siblingFolder.id,
      createdByUserId: owner.id,
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder editor',
      role: 'edit',
      scopeType: 'folder',
      scopeId: folder.id,
    })

    await expect(requireAgentNoteAccess(context, childNote.id, 'edit')).resolves.toMatchObject({
      note: { id: childNote.id },
    })
    await expect(requireAgentFileAccess(context, workspace.id, childFile.id, 'edit')).resolves.toMatchObject({
      file: { id: childFile.id },
      role: 'edit',
    })
    await expect(requireAgentNoteAccess(context, siblingNote.id, 'view')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(requireAgentFileAccess(context, workspace.id, siblingFile.id, 'view')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('does not derive file access from accessible note refs', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('agent-ref'),
      config: { links: { path: 'shortest', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const file = await insertFile(workspace.id, {
      name: 'asset.png',
      path: 'asset.png',
      createdByUserId: owner.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Source',
      content: '![[asset.png]]',
    })
    await reindexNoteRefs(note)

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Ref reader',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })

    await expect(requireAgentFileAccess(context, workspace.id, file.id, 'view')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(requireAgentFileAccess(context, workspace.id, file.id, 'edit')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(resolveFileHrefForAgent(context, workspace.id, note.id, 'asset.png')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('does not let note-scoped agents reserve files under hidden parent folders', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-file-reserve') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden uploads' })
    const note = await insertNote(workspace.id, {
      name: 'Upload source',
      parentFolderId: hiddenFolder.id,
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Note editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })

    await expect(reserveFileForAgent(context, {
      fileName: 'agent.png',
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

  it('projects folder-scoped agent file reservation paths under hidden ancestors', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-file-project') })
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
    const ungrantedFolder = await insertFolder(workspace.id, { name: 'Ungrantable' })
    const note = await insertNote(workspace.id, {
      name: 'Upload source',
      parentFolderId: visibleFolder.id,
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder editor',
      role: 'edit',
      scopeType: 'folder',
      scopeId: visibleFolder.id,
    })

    const reserved = await reserveFileForAgent(context, {
      fileName: 'agent.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })

    expect(reserved).toMatchObject({
      href: 'agent.png',
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/agent.png',
      state: 'reserved',
    })
    const projected = JSON.stringify(reserved)
    expect(projected).not.toContain(hiddenRoot.id)
    expect(projected).not.toContain('Secret')

    const uploaded = await uploadReservedFileForAgent(context, workspace.id, reserved.id, pngFile('agent.png'))
    expect(uploaded).toMatchObject({
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/agent.png',
      state: 'ready',
    })
    const uploadedProjection = JSON.stringify(uploaded)
    expect(uploadedProjection).not.toContain(hiddenRoot.id)
    expect(uploadedProjection).not.toContain('Secret')

    const resolved = await resolveFileHrefForAgent(context, workspace.id, note.id, 'agent.png')
    expect(resolved).toMatchObject({
      id: reserved.id,
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/agent.png',
      resolvedPath: 'Visible uploads/agent.png',
    })
    const resolvedProjection = JSON.stringify(resolved)
    expect(resolvedProjection).not.toContain(hiddenRoot.id)
    expect(resolvedProjection).not.toContain('Secret')

    const renamed = await renameFileForAgent(context, reserved.id, 'renamed', workspace.id)
    expect(renamed).toMatchObject({
      parentFolderId: visibleFolder.id,
      path: 'Visible uploads/renamed.png',
    })
    await expect(moveFileForAgent(context, reserved.id, childFolder.id, workspace.id)).rejects.toMatchObject({ status: 404 })
    const { context: manager } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder manager',
      role: 'full_access',
      scopeType: 'folder',
      scopeId: visibleFolder.id,
    })
    const moved = await moveFileForAgent(manager, reserved.id, childFolder.id, workspace.id)
    expect(moved).toMatchObject({
      parentFolderId: childFolder.id,
      path: 'Visible uploads/Child/renamed.png',
    })
    await expect(moveFileForAgent(manager, reserved.id, ungrantedFolder.id, workspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    const mutationProjection = JSON.stringify({ moved, renamed })
    expect(mutationProjection).not.toContain(hiddenRoot.id)
    expect(mutationProjection).not.toContain('Secret')
  })

  it('keeps guest file access when the sharer leaves without revoking shares', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-creator-removed') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Granted uploads' })
    const childFolder = await insertFolder(workspace.id, {
      name: 'Child',
      parentFolderId: folder.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Upload source',
      parentFolderId: folder.id,
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder manager',
      role: 'full_access',
      scopeType: 'folder',
      scopeId: folder.id,
    })
    await db
      .delete(members)
      .where(and(eq(members.workspaceId, workspace.id), eq(members.userId, owner.id)))

    const reserved = await reserveFileForAgent(context, {
      fileName: 'agent.png',
      noteId: note.id,
      size: 8,
      workspaceId: workspace.id,
    })
    expect(reserved).toMatchObject({
      href: 'agent.png',
      parentFolderId: folder.id,
      path: 'Granted uploads/agent.png',
    })

    const uploaded = await uploadReservedFileForAgent(context, workspace.id, reserved.id, pngFile('agent.png'))
    expect(uploaded).toMatchObject({
      href: 'Granted uploads/agent.png',
      parentFolderId: folder.id,
      path: 'Granted uploads/agent.png',
      state: 'ready',
    })

    const renamed = await renameFileForAgent(context, reserved.id, 'renamed', workspace.id)
    expect(renamed).toMatchObject({
      favorite: false,
      parentFolderId: folder.id,
      path: 'Granted uploads/renamed.png',
    })

    const moved = await moveFileForAgent(context, reserved.id, childFolder.id, workspace.id)
    expect(moved).toMatchObject({
      favorite: false,
      parentFolderId: childFolder.id,
      path: 'Granted uploads/Child/renamed.png',
    })

    const fileRow = await db.query.files.findFirst({ where: eq(files.id, reserved.id) })
    expect(fileRow).toMatchObject({
      createdByAgentId: context.agent.id,
      createdByUserId: null,
    })
  })

  it('keeps agent comments attributed to the agent after creator membership is removed', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-comment-creator-removed') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Comment source',
      content: 'Hello agent',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .delete(members)
      .where(and(eq(members.workspaceId, workspace.id), eq(members.userId, owner.id)))

    const state = await getAgentNoteState(context, note.id, [])
    const result = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'Hello agent' },
        text: 'Agent-only comment',
      }],
    })

    const [thread] = await db.select().from(commentThreads).where(eq(commentThreads.noteId, note.id))
    const [message] = await db.select().from(commentMessages).where(eq(commentMessages.threadId, thread.id))
    expect(thread).toMatchObject({
      createdByAgentId: context.agent.id,
      createdByUserId: null,
    })
    expect(message).toMatchObject({
      agentId: context.agent.id,
      userId: null,
    })

    const serialized = JSON.stringify(result)
    expect(serialized).toContain(context.agent.id)
    expect(serialized).not.toContain(owner.id)
  })

  it('stores agent comment anchors as resolvable Yjs ranges', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-comment-anchor') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Comment source',
      content: 'Hello agent',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    const result = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'Hello' },
        text: 'Visible comment',
      }],
    })

    const thread = (result.results[0] as { thread: { anchorStart: string; anchorEnd: string; createdText: string } }).thread
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, await loadOrCreateDocState(note.id))
    const ytext = ydoc.getText('content')
    const range = resolveYjsTextRange(ydoc, ytext, thread.anchorStart, thread.anchorEnd)

    expect(range).toEqual({ from: 0, to: 5 })
    expect(result.selection).toEqual({ anchor: 0, head: 5 })
    expect(ytext.toString().slice(range!.from, range!.to)).toBe('Hello')
    expect(thread.createdText).toBe('Hello')
    ydoc.destroy()
  })

  it('writes agent edits through the stored Yjs document', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-yjs-write') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Agent edit source',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    await applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Alpha',
        newText: 'Beta',
      }],
    })

    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, await loadOrCreateDocState(note.id))
    expect(ydoc.getText('content').toString()).toBe('Beta')
    ydoc.destroy()
    const updated = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(updated?.content).toBe('Beta')
  })

  it('lets edit agents initialize empty notes without a block ref', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-empty-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Untitled',
      content: '',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Empty note editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    await applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'insert_after',
        blocks: [{ markdown: '# pixelOS Company Home' }],
      }],
    })

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(updated).toMatchObject({
      content: '# pixelOS Company Home',
      name: 'pixelOS Company Home',
    })

    const updatedState = await getAgentNoteState(context, note.id, [])
    await expect(applyAgentEdits(context, note.id, {
      baseToken: updatedState.mutationBase.token,
      operations: [{
        op: 'insert_after',
        blocks: [{ markdown: 'Missing target' }],
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 400)
      expect((error as { code?: string }).code).toBe('precise_ref_required')
      return true
    })
  })

  it('lets workspace edit agents create notes attributed to the agent', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-create-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const context = await personalEditor(owner.id, workspace.id)

    const created = await createAgentNote(context, {
      content: '# Agent-created note',
      parentFolderId: null,
    })

    expect(created).toMatchObject({
      markdown: '# Agent-created note',
      note: {
        name: 'Agent-created note',
        parentFolderId: null,
        workspaceId: workspace.id,
      },
    })
    const version = await db.query.noteVersions.findFirst({
      where: eq(noteVersions.noteId, created.note.id),
    })
    const actor = await db.query.noteVersionActors.findFirst({
      where: eq(noteVersionActors.versionId, version!.id),
    })
    expect(actor).toMatchObject({
      actorKind: 'agent',
      agentId: context.agent.id,
      userId: null,
    })
  })

  it('rejects stale agent grants when the share or token was revoked after authentication', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    const { created, context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Shared editor', role: 'edit', scopeType: 'folder', scopeId: folder.id,
    })
    await db.delete(shares).where(eq(shares.id, created.shareId))
    await expect(createAgentNote(context, { parentFolderId: folder.id })).rejects.toMatchObject({ status: 404 })
    const member = await personalEditor(owner.id, workspace.id)
    await db.update(agentTokens).set({ revokedAt: new Date().toISOString() }).where(eq(agentTokens.id, member.token.id))
    await expect(createAgentFolder(member, { parentFolderId: null })).rejects.toMatchObject({ status: 404 })
  })

  it('limits agent note creation to editable workspace and folder scopes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-create-scope') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Granted' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: folder.id })
    const other = await insertFolder(workspace.id, { name: 'Other' })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder creator',
      role: 'edit',
      scopeType: 'folder',
      scopeId: folder.id,
    })

    await expect(createAgentNote(context, {
      content: '# Inside scope',
      parentFolderId: child.id,
    })).resolves.toMatchObject({
      note: { parentFolderId: child.id },
    })
    await expect(createAgentNote(context, {
      content: '# Root',
      parentFolderId: null,
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(createAgentNote(context, {
      content: '# Outside scope',
      parentFolderId: other.id,
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })

    const note = await insertNote(workspace.id, { name: 'Note grant' })
    const noteAgent = await createAgentContext(owner.id, workspace.id, {
      name: 'Note editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    await expect(createAgentNote(noteAgent.context, {
      content: '# Sibling',
      parentFolderId: null,
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('lets edit agents create folders only within editable container scopes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-create-folder') })
    await insertMember(workspace.id, owner.id, 'owner')
    const granted = await insertFolder(workspace.id, { name: 'Granted' })
    const child = await insertFolder(workspace.id, { name: 'Child', parentFolderId: granted.id })
    const other = await insertFolder(workspace.id, { name: 'Other' })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder editor',
      role: 'edit',
      scopeType: 'folder',
      scopeId: granted.id,
    })

    await expect(createAgentFolder(context, { parentFolderId: child.id })).resolves.toMatchObject({
      name: 'Untitled Folder',
      parentFolderId: child.id,
      workspaceId: workspace.id,
    })
    await expect(createAgentFolder(context, { parentFolderId: other.id })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(createAgentFolder(context, { parentFolderId: null })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('rejects ambiguous agent comment quote anchors before writing a thread', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-comment-ambiguous') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Comment source',
      content: '7\n\nSeven repeats 7.',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    await expect(applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: '7' },
        text: 'Ambiguous comment',
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 409)
      expect((error as { code?: string }).code).toBe('ambiguous_match')
      return true
    })

    const noteThreads = await db.select().from(commentThreads).where(eq(commentThreads.noteId, note.id))
    expect(noteThreads).toHaveLength(0)
  })

  it('keeps agent note history attributed to the agent after creator membership is removed', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const viewer = await insertUser({ email: `${id('viewer')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-history-creator-removed') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, viewer.id, 'admin')
    const note = await insertNote(workspace.id, {
      name: 'History source',
      content: 'Alpha',
    })
    const { context, created } = await createAgentContext(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    await db
      .delete(members)
      .where(and(eq(members.workspaceId, workspace.id), eq(members.userId, owner.id)))

    const state = await getAgentNoteState(context, note.id, [])
    await expect(applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Alpha',
        newText: 'Beta',
      }],
    })).resolves.toMatchObject({
      selection: { anchor: 0, head: 4 },
    })

    expect(listAgentNoteEvents(note.id, null).events).toMatchObject([
      { type: 'text.settled', data: { agentId: context.agent.id } },
    ])
    const [version] = await db.select().from(noteVersions).where(eq(noteVersions.noteId, note.id))
    expect(version).toMatchObject({
      content: 'Beta',
      trigger: 'edit',
    })

    const versionActors = await db.select().from(noteVersionActors).where(eq(noteVersionActors.versionId, version.id))
    expect(versionActors).toHaveLength(1)
    expect(versionActors[0]).toMatchObject({
      actorKind: 'agent',
      agentId: context.agent.id,
      userId: null,
    })

    const history = await listNoteHistoryForUser(viewer.id, note.id, workspace.id)
    expect(history).toHaveLength(1)
    expect(history[0].actors).toEqual([{
      id: context.agent.id,
      name: created.guest.name + ' via API key',
      handle: null,
      email: null,
      image: null,
      kind: 'agent',
    }])
    expect(JSON.stringify(history)).not.toContain(owner.id)
  })

  it('does not mutate notes for dry-run or stale agent edits', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-edit-contract') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Edit source',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    await expect(applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      dryRun: true,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Alpha',
        newText: 'Beta',
      }],
    })).resolves.toMatchObject({
      dryRun: true,
      ok: true,
      selection: { anchor: 0, head: 4 },
    })
    await expect(db.query.notes.findFirst({ where: eq(notes.id, note.id) })).resolves.toMatchObject({
      content: 'Alpha',
    })

    await applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Alpha',
        newText: 'Beta',
      }],
    })
    await expect(applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Beta',
        newText: 'Gamma',
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 409)
      return true
    })
    await expect(db.query.notes.findFirst({ where: eq(notes.id, note.id) })).resolves.toMatchObject({
      content: 'Beta',
    })
  })

  it('rejects note persistence when the expected base timestamp changed', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-persist-cas') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'CAS source',
      content: 'Alpha',
    })
    const concurrentUpdatedAt = new Date(Date.parse(note.updatedAt) + 1_000).toISOString()

    await db
      .update(notes)
      .set({ content: 'Concurrent write', updatedAt: concurrentUpdatedAt })
      .where(eq(notes.id, note.id))

    await expect(commitCheckpoint({
      kind: 'rewrite', base: note, actor: { kind: 'user', userId: owner.id }, content: 'Agent write',
      replacements: [{ from: 0, to: 5, oldText: 'Alpha', newText: 'Agent write' }],
    })).resolves.toBeNull()
    await expect(db.query.notes.findFirst({ where: eq(notes.id, note.id) })).resolves.toMatchObject({
      content: 'Concurrent write',
      updatedAt: concurrentUpdatedAt,
    })
  })

  it('denies direct edits to comment-only agents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-edit-denied') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Comment only',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    await expect(applyAgentEdits(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        op: 'find_replace_in_doc',
        oldText: 'Alpha',
        newText: 'Beta',
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(db.query.notes.findFirst({ where: eq(notes.id, note.id) })).resolves.toMatchObject({
      content: 'Alpha',
    })
  })

  it('rejects multiple supported agent ops before mutating', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-ops-rewrites') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Rewrite source',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Editor',
      role: 'edit',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])

    const created = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'Alpha' },
        text: 'Existing comment',
      }],
    })
    const threadId = (created.results[0] as { thread: { id: string } }).thread.id

    await expect(applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [
        {
          type: 'comment.reply',
          markId: threadId,
          text: 'Should not persist',
        },
        {
          type: 'comment.resolve',
          markId: threadId,
        },
      ],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 400)
      return true
    })
    await expect(db.select().from(commentMessages).where(eq(commentMessages.threadId, threadId))).resolves.toHaveLength(1)
    await expect(db.select().from(commentThreads).where(and(eq(commentThreads.id, threadId), eq(commentThreads.noteId, note.id)))).resolves.toMatchObject([
      expect.objectContaining({ resolvedAt: null }),
    ])
  })

  it('applies agent comment replies with resolve atomically', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-reply-resolve') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Reply source',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])
    const created = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'Alpha' },
        text: 'Initial comment',
      }],
    })
    const threadId = (created.results[0] as { thread: { id: string } }).thread.id

    const replied = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.reply',
        markId: threadId,
        resolve: true,
        text: 'Resolved in same operation',
      }],
    })

    const thread = (replied.results[0] as { thread: { resolvedAt: string | null; resolvedBy: { id: string } | null } }).thread
    expect(thread.resolvedAt).toEqual(expect.any(String))
    expect(thread.resolvedBy).toMatchObject({ id: context.agent.id, kind: 'agent' })
    await expect(db.select().from(commentMessages).where(eq(commentMessages.threadId, threadId))).resolves.toHaveLength(2)
    await expect(db.select().from(commentThreads).where(and(eq(commentThreads.id, threadId), eq(commentThreads.noteId, note.id)))).resolves.toMatchObject([
      expect.objectContaining({
        resolvedAt: expect.any(String),
        resolvedByAgentId: context.agent.id,
        resolvedByUserId: null,
      }),
    ])
  })

  it('rejects agent comment replies to resolved threads without inserting messages', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-reply-resolved') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      name: 'Resolved reply source',
      content: 'Alpha',
    })
    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Commenter',
      role: 'comment',
      scopeType: 'note',
      scopeId: note.id,
    })
    const state = await getAgentNoteState(context, note.id, [])
    const created = await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'Alpha' },
        text: 'Initial comment',
      }],
    })
    const threadId = (created.results[0] as { thread: { id: string } }).thread.id
    await applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.resolve',
        markId: threadId,
      }],
    })

    await expect(applyAgentOps(context, note.id, {
      baseToken: state.mutationBase.token,
      operations: [{
        type: 'comment.reply',
        markId: threadId,
        resolve: true,
        text: 'Should not persist',
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(db.select().from(commentMessages).where(eq(commentMessages.threadId, threadId))).resolves.toHaveLength(1)
  })

  it('scopes agent comment replies and resolves to the current note', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-comment-scope') })
    await insertMember(workspace.id, owner.id, 'owner')
    const firstNote = await insertNote(workspace.id, {
      name: 'First',
      content: 'First body',
    })
    const secondNote = await insertNote(workspace.id, {
      name: 'Second',
      content: 'Second body',
    })
    const context = await personalEditor(owner.id, workspace.id)
    const firstState = await getAgentNoteState(context, firstNote.id, [])
    const created = await applyAgentOps(context, firstNote.id, {
      baseToken: firstState.mutationBase.token,
      operations: [{
        type: 'comment.add',
        anchor: { quote: 'First body' },
        text: 'First comment',
      }],
    })
    const threadId = (created.results[0] as { thread: { id: string } }).thread.id
    const secondState = await getAgentNoteState(context, secondNote.id, [])

    await expect(applyAgentOps(context, secondNote.id, {
      baseToken: secondState.mutationBase.token,
      operations: [{
        type: 'comment.reply',
        markId: threadId,
        text: 'Wrong note reply',
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(applyAgentOps(context, secondNote.id, {
      baseToken: secondState.mutationBase.token,
      operations: [{
        type: 'comment.resolve',
        markId: threadId,
      }],
    })).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })

    await expect(db.select().from(commentMessages).where(eq(commentMessages.threadId, threadId))).resolves.toHaveLength(1)
  })

  it('rejects agent file moves to folders outside the file workspace', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const firstWorkspace = await insertWorkspace(owner.id, { handle: id('agent-move-first') })
    const secondWorkspace = await insertWorkspace(owner.id, { handle: id('agent-move-second') })
    await insertMember(firstWorkspace.id, owner.id, 'owner')
    await insertMember(secondWorkspace.id, owner.id, 'owner')
    const file = await insertFile(firstWorkspace.id, {
      name: 'asset.png',
      path: 'asset.png',
      createdByUserId: owner.id,
    })
    const otherFolder = await insertFolder(secondWorkspace.id, { name: 'Other workspace' })

    const context = await personalEditor(owner.id, firstWorkspace.id)

    await expect(moveFileForAgent(context, file.id, otherFolder.id, firstWorkspace.id)).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('denies configured root upload destinations before creating folders for folder-scoped agents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('agent-root-upload'),
      config: { files: { base: 'workspace-root', path: 'Attachments' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Granted notes' })
    const note = await insertNote(workspace.id, {
      name: 'Upload source',
      parentFolderId: folder.id,
    })

    const { context } = await createAgentContext(owner.id, workspace.id, {
      name: 'Folder editor',
      role: 'edit',
      scopeType: 'folder',
      scopeId: folder.id,
    })

    await expect(reserveFileForAgent(context, {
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

  it('rejects agents after credentials are revoked through the service', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-revoke') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Granted' })

    const credential = await createGuestKey(owner.id, workspace.id, {
      name: 'Credential revoked',
      role: 'view',
      scopeType: 'note',
      scopeId: note.id,
    })
    await revokePersonalAgentForUser(credential.guest.id, credential.agent.id)

    await expect(agentContextForToken(credential.token)).rejects.toSatisfy((error) => {
      expectApiError(error, 401)
      return true
    })
  })

  it('does not cross workspace boundaries for valid resource ids', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const firstWorkspace = await insertWorkspace(owner.id, { handle: id('agent-first') })
    const secondWorkspace = await insertWorkspace(owner.id, { handle: id('agent-second') })
    await insertMember(firstWorkspace.id, owner.id, 'owner')
    await insertMember(secondWorkspace.id, owner.id, 'owner')
    const grantedNote = await insertNote(firstWorkspace.id, { name: 'Granted' })
    const otherNote = await insertNote(secondWorkspace.id, { name: 'Other note' })
    const otherFile = await insertFile(secondWorkspace.id, {
      name: 'other.png',
      path: 'other.png',
      createdByUserId: owner.id,
    })

    const { context } = await createAgentContext(owner.id, firstWorkspace.id, {
      name: 'Workspace bounded',
      role: 'edit',
      scopeType: 'note',
      scopeId: grantedNote.id,
    })

    await expect(requireAgentNoteAccess(context, otherNote.id, 'view')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
    await expect(requireAgentFileAccess(context, secondWorkspace.id, otherFile.id, 'view')).rejects.toSatisfy((error) => {
      expectApiError(error, 404)
      return true
    })
  })
})

async function personalEditor(userId: string, workspaceId: string) {
  const key = await createPersonalAgentForUser(userId, {
    name: 'Editor', access: 'edit', selectedWorkspaces: [workspaceId], expiresInDays: 7,
  })
  return requireAgentContext(new Request('http://agent.test/?workspaceId=' + workspaceId, {
    headers: { authorization: 'Bearer ' + key.token },
  }))
}

async function createAgentContext(
  userId: string,
  workspaceId: string,
  input: Parameters<typeof createGuestKey>[2],
) {
  const created = await createGuestKey(userId, workspaceId, input)
  const context = await agentContextForToken(created.token)
  return { created, context }
}

async function agentContextForToken(token: string) {
  return requireAgentContext(new Request('http://agent.test', {
    headers: { authorization: `Bearer ${token}` },
  }))
}

function pngFile(name: string) {
  return new File([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ], name, { type: 'image/png' })
}
