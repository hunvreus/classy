import { expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import * as Y from 'yjs'

import { deployment } from '@/server/deployment'
import { ApiError } from '@/server/api-error'
import { getOrCreateWorkspaceForUser } from '@/server/workspace/service'
import { updateProfileForUser } from '@/server/profile/service'
import { db } from '@/db'
import { invites, jobs, members, notifications, notes, noteStates, shares, workspaces } from '@/db/app-schema'
import { agentActorRef, userActorRef } from '@/server/actors'
import { createCommentMessageForUser, createCommentThreadForUser, listCommentThreadsForUser } from '@/server/comments/service'
import { getPublicNotePage } from '@/server/workspace/public-note'
import { getCollabSessionData } from '@/server/collab/session'
import { flushDocState } from '@/server/collab/state'
import { deliverNotification } from '@/server/notifications/delivery'
import { sendEmail } from '@/server/email/service'
import { listNoteEventsForUser, recordEvent } from '@/server/events/service'
import { claimedInviteDestination, claimPendingInviteForUser, grantResourceAccessByEmail, materializePendingInvitesForUser } from '@/server/invites/service'
import { listSharesForUser, upsertUserShareForUser } from '@/server/shares/service'
import { userVersionActor } from '@/server/workspace/history'
import {
  createNoteForUser,
  deleteNoteForUser,
  getNoteForUser,
  moveNoteForUser,
  updateNoteContentForUser,
  duplicateNoteForUser,
  updateNoteFavoriteForUser,
  updateNoteLocksForUser,
} from '@/server/workspace/note'
import { getWorkspaceMetadata, getWorkspaceView, listAccessibleWorkspacesForUser, resolveWorkspaceHandleForUser } from '@/server/workspace/view'
import { describeDb, expectApiError, setupDbTests } from './permissions-helpers'
import { id, insertFolder, insertInvite, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'

vi.mock(import('@/server/email/service'), async original => ({
  ...await original(),
  sendEmail: vi.fn(),
}))


describeDb('permissions database integration', () => {
  setupDbTests()

  it('returns a narrow public note page for direct public note shares', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('public-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      content: '# Public\n\n<script>alert("no")</script>\n\n[Classy](https://example.com) ![tracker](https://tracking.invalid/image)',
      name: 'Public note',
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'comment',
      createdByUserId: owner.id,
    })

    const page = await getPublicNotePage(workspace.handle, note.id)

    expect(page).toEqual({
      accessLevel: 'comment',
      html: expect.stringContaining('<h1>Public</h1>'),
      title: 'Public note',
    })
    expect(page?.html).toContain('href="https://example.com"')
    expect(page?.html).not.toContain('<script')
    expect(page?.html).not.toContain('tracking.invalid')
    expect(page?.html).toContain('noreferrer')
  })

  it('returns public note pages through inherited public folder shares', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('public-folder-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    const child = await insertFolder(workspace.id, { parentFolderId: folder.id })
    const note = await insertNote(workspace.id, { parentFolderId: child.id })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(getPublicNotePage(workspace.handle, note.id)).resolves.toMatchObject({
      accessLevel: 'edit',
      title: note.name,
    })
  })

  it('does not expose child notes through private folder shares', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('private-folder-public-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    const note = await insertNote(workspace.id, { parentFolderId: folder.id })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(getPublicNotePage(workspace.handle, note.id)).resolves.toBeNull()
  })

  it('does not return public note pages for private, wrong-handle, or deleted notes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('private-public-note') })
    await insertMember(workspace.id, owner.id, 'owner')
    const privateNote = await insertNote(workspace.id, { name: 'Private note' })
    const publicNote = await insertNote(workspace.id, { name: 'Public note' })
    const deletedNote = await insertNote(workspace.id, {
      deletedAt: new Date().toISOString(),
      name: 'Deleted note',
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: publicNote.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: deletedNote.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await expect(getPublicNotePage(workspace.handle, privateNote.id)).resolves.toBeNull()
    await expect(getPublicNotePage('wrong-handle', publicNote.id)).resolves.toBeNull()
    await expect(getPublicNotePage(workspace.handle, deletedNote.id)).resolves.toBeNull()
  })



  it('denies wrong-account resource access with a generic 404', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const other = await insertUser({ email: `${id('other')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('wrong-account') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)

    await expect(getNoteForUser(other.id, note.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('allows shared users to write inside editable folders but not at workspace root', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('editable-folder') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(createNoteForUser(shared.id, null, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })

    const note = await createNoteForUser(shared.id, folder.id, workspace.id)
    expect(note.parentFolderId).toBe(folder.id)
    expect(note.permissions.canDelete).toBe(false)

    await expect(deleteNoteForUser(shared.id, note.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('projects directly shared resources without exposing ancestor folders', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('projection') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder1 = await insertFolder(workspace.id, { name: 'Folder 1' })
    const folder2 = await insertFolder(workspace.id, { name: 'Folder 2', parentFolderId: folder1.id })
    const folder3 = await insertFolder(workspace.id, { name: 'Folder 3', parentFolderId: folder2.id })
    const note1 = await insertNote(workspace.id, { name: 'Note 1', parentFolderId: folder1.id })
    const note2 = await insertNote(workspace.id, { name: 'Note 2', parentFolderId: folder3.id })

    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note1.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder3.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const [view, accessibleWorkspaces] = await Promise.all([
      getWorkspaceView(shared.id, workspace.id),
      listAccessibleWorkspacesForUser(shared.id),
    ])

    expect(view.permissions.membershipRole).toBeNull()
    expect(accessibleWorkspaces.find((item) => item.id === workspace.id)).toMatchObject({ accessKind: 'shared', role: null })
    expect(view.folders.map((folder) => ({ id: folder.id, parentFolderId: folder.parentFolderId }))).toEqual([
      { id: folder3.id, parentFolderId: null },
    ])
    expect(view.notes.map((note) => ({ id: note.id, parentFolderId: note.parentFolderId }))).toEqual([
      { id: note1.id, parentFolderId: null },
      { id: note2.id, parentFolderId: folder3.id },
    ])
    expect(view.notes.find((note) => note.id === note1.id)?.permissions.canDuplicate).toBe(false)
    expect(view.notes.find((note) => note.id === note2.id)?.permissions.canDuplicate).toBe(false)
  })

  it('returns workspace metadata without requiring a full workspace projection', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('metadata') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await expect(getWorkspaceMetadata(owner.id, workspace.id)).resolves.toMatchObject({
      workspace: { id: workspace.id },
      permissions: {
        membershipRole: 'owner',
        canCreateRootEntries: true,
        canManageWorkspace: true,
        canUseTrash: true,
      },
    })
    await expect(getWorkspaceMetadata(shared.id, workspace.id)).resolves.toMatchObject({
      workspace: { id: workspace.id },
      permissions: {
        membershipRole: null,
        canCreateRootEntries: false,
        canManageWorkspace: false,
        canUseTrash: false,
      },
    })
  })

  it('projects directly shared note mutation responses without exposing hidden parents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('projected-mutations') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden folder' })
    const note = await insertNote(workspace.id, {
      name: 'Projected note',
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

    await expect(getWorkspaceView(shared.id, workspace.id)).resolves.toMatchObject({
      notes: [{ id: note.id, parentFolderId: null }],
    })
    await expect(getNoteForUser(shared.id, note.id, workspace.id)).resolves.toMatchObject({
      id: note.id,
      parentFolderId: null,
    })
    await expect(updateNoteContentForUser(shared.id, note.id, '# Changed', workspace.id)).resolves.toMatchObject({
      id: note.id,
      parentFolderId: null,
    })
    await expect(updateNoteFavoriteForUser(shared.id, note.id, true, workspace.id)).resolves.toMatchObject({
      id: note.id,
      favorite: true,
      parentFolderId: null,
    })
    await expect(updateNoteLocksForUser(shared.id, note.id, { locked: true }, workspace.id)).resolves.toMatchObject({
      id: note.id,
      locked: true,
      parentFolderId: null,
    })
  }, 10_000)

  it('writes user content updates through the stored Yjs document', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('yjs-user-write') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      content: '# Old title\n\nOld body',
      name: 'Old title',
    })

    await getCollabSessionData(owner.id, note.id)

    await updateNoteContentForUser(owner.id, note.id, '# New title\n\nNew body', workspace.id)

    const session = await getCollabSessionData(owner.id, note.id)
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, Buffer.from(session.initialState, 'base64url'))
    expect(ydoc.getText('content').toString()).toBe('# New title\n\nNew body')
    ydoc.destroy()
    expect(session.initialContent).toBe('# New title\n\nNew body')

    const events = await listNoteEventsForUser(owner.id, workspace.id, note.id)
    expect(events[0]).toMatchObject({
      type: 'note.renamed',
      data: {
        name: 'New title',
        oldName: 'Old title',
      },
    })
  })

  it('rejects user content updates when the stored Yjs document is newer than the projection', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('yjs-user-stale') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, {
      content: '# Old title\n\nOld body',
      name: 'Old title',
    })
    await getCollabSessionData(owner.id, note.id)

    const liveDoc = new Y.Doc()
    const state = await db.query.noteStates.findFirst({ where: eq(noteStates.noteId, note.id) })
    expect(state).toBeTruthy()
    Y.applyUpdate(liveDoc, new Uint8Array(state?.ydoc ?? Buffer.from([])))
    const ytext = liveDoc.getText('content')
    liveDoc.transact(() => {
      ytext.delete(0, ytext.length)
      ytext.insert(0, '# Yjs title\n\nYjs body')
    })
    await flushDocState(note.id, liveDoc, [userVersionActor(owner.id, new Date().toISOString())], [], { trigger: 'test' })
    liveDoc.destroy()

    await db.update(notes).set({ content: '# Old title\n\nOld body' }).where(eq(notes.id, note.id))

    await expect(updateNoteContentForUser(owner.id, note.id, '# New title\n\nNew body', workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 409)
      return true
    })

    const session = await getCollabSessionData(owner.id, note.id)
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, Buffer.from(session.initialState, 'base64url'))
    expect(ydoc.getText('content').toString()).toBe('# Yjs title\n\nYjs body')
    ydoc.destroy()
  })

  it('projects activity events for directly shared notes without exposing hidden parents', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('projected-activity') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, { name: 'Secret Clients' })
    const oldParent = await insertFolder(workspace.id, {
      name: 'Acme Confidential',
      parentFolderId: hiddenRoot.id,
    })
    const newParent = await insertFolder(workspace.id, {
      name: 'Beta Confidential',
      parentFolderId: hiddenRoot.id,
    })
    const note = await insertNote(workspace.id, {
      name: 'Shared plan',
      parentFolderId: oldParent.id,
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

    await moveNoteForUser(owner.id, note.id, newParent.id, workspace.id)

    const [memberEvents, sharedEvents] = await Promise.all([
      listNoteEventsForUser(owner.id, workspace.id, note.id),
      listNoteEventsForUser(shared.id, workspace.id, note.id),
    ])

    expect(memberEvents[0]).toMatchObject({
      parentResourceId: newParent.id,
      data: {
        oldParentFolderId: oldParent.id,
        parentFolderId: newParent.id,
        oldPath: 'Secret Clients/Acme Confidential/Shared plan',
        newPath: 'Secret Clients/Beta Confidential/Shared plan',
      },
    })

    const projected = JSON.stringify(sharedEvents)
    expect(projected).not.toContain(hiddenRoot.id)
    expect(projected).not.toContain(oldParent.id)
    expect(projected).not.toContain(newParent.id)
    expect(projected).not.toContain('Secret Clients')
    expect(projected).not.toContain('Acme Confidential')
    expect(projected).not.toContain('Beta Confidential')
    expect(sharedEvents[0]).toMatchObject({
      resourceId: note.id,
      resourceType: 'note',
      type: 'note.moved',
      parentResourceId: null,
      parentResourceType: null,
      data: {
        name: 'Shared plan',
        oldName: 'Shared plan',
      },
    })
    expect(sharedEvents[0]?.data).not.toHaveProperty('oldParentFolderId')
    expect(sharedEvents[0]?.data).not.toHaveProperty('parentFolderId')
    expect(sharedEvents[0]?.data).not.toHaveProperty('oldPath')
    expect(sharedEvents[0]?.data).not.toHaveProperty('newPath')
  }, 10_000)

  it('records agent activity with structured actor fields', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('agent-activity-actor') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Agent event' })

    const event = await recordEvent({
      actor: agentActorRef('agent_activity_1'),
      workspaceId: workspace.id,
      type: 'note.locked',
      resource: { type: 'note', id: note.id },
      data: { name: note.name, locked: true },
    })

    expect(event).toMatchObject({
      actorKind: 'agent',
      actorUserId: null,
      actorAgentId: 'agent_activity_1',
    })
  })

  it('projects hidden note parents and unknown activity fields for directly shared notes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('projected-activity-parent') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenParent = await insertNote(workspace.id, { name: 'Hidden parent' })
    const note = await insertNote(workspace.id, { name: 'Shared child' })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    await recordEvent({
      actor: userActorRef(owner.id),
      workspaceId: workspace.id,
      type: 'note.renamed',
      resource: { type: 'note', id: note.id },
      parentResource: { type: 'note', id: hiddenParent.id },
      data: {
        name: 'Shared child',
        oldName: 'Old shared child',
        targetId: hiddenParent.id,
        targetPath: 'Hidden parent/Shared child',
      },
    })

    const [memberEvents, sharedEvents] = await Promise.all([
      listNoteEventsForUser(owner.id, workspace.id, note.id),
      listNoteEventsForUser(shared.id, workspace.id, note.id),
    ])

    expect(memberEvents[0]).toMatchObject({
      parentResourceId: hiddenParent.id,
      parentResourceType: 'note',
      data: {
        targetId: hiddenParent.id,
        targetPath: 'Hidden parent/Shared child',
      },
    })
    expect(sharedEvents[0]).toMatchObject({
      parentResourceId: null,
      parentResourceType: null,
      data: {
        name: 'Shared child',
        oldName: 'Old shared child',
      },
    })
    expect(sharedEvents[0]?.data).not.toHaveProperty('targetId')
    expect(sharedEvents[0]?.data).not.toHaveProperty('targetPath')

    const projected = JSON.stringify(sharedEvents)
    expect(projected).not.toContain(hiddenParent.id)
    expect(projected).not.toContain('Hidden parent')
  }, 10_000)

  it('projects ref rewrite activity details for directly shared notes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('projected-ref-activity') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Secret Clients' })
    const hiddenTarget = await insertNote(workspace.id, {
      name: 'Budget',
      parentFolderId: hiddenFolder.id,
    })
    const source = await insertNote(workspace.id, {
      name: 'Shared source',
      content: 'See [[Budget]]',
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: source.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await recordEvent({
      actor: userActorRef(owner.id),
      workspaceId: workspace.id,
      type: 'ref.rewritten',
      resource: { type: 'note', id: source.id },
      data: {
        reason: 'target_moved',
        replacements: [{
          oldHref: 'Secret Clients/Budget',
          newHref: 'Secret Clients/Budget 2026',
          targetId: hiddenTarget.id,
        }],
      },
    })

    const [memberEvents, sharedEvents] = await Promise.all([
      listNoteEventsForUser(owner.id, workspace.id, source.id),
      listNoteEventsForUser(shared.id, workspace.id, source.id),
    ])

    expect(memberEvents[0]?.data).toMatchObject({
      replacements: [{
        oldHref: 'Secret Clients/Budget',
        newHref: 'Secret Clients/Budget 2026',
        targetId: hiddenTarget.id,
      }],
    })
    expect(sharedEvents[0]?.data).toMatchObject({
      reason: 'target_moved',
    })
    expect(sharedEvents[0]?.data).not.toHaveProperty('replacements')

    const projected = JSON.stringify(sharedEvents)
    expect(projected).not.toContain(hiddenTarget.id)
    expect(projected).not.toContain(hiddenFolder.id)
    expect(projected).not.toContain('Secret Clients')
  }, 10_000)

  it('collapses overlapping folder shares and excludes unrelated siblings', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('overlap') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder1 = await insertFolder(workspace.id, { name: 'Folder 1' })
    const folder2 = await insertFolder(workspace.id, { name: 'Folder 2', parentFolderId: folder1.id })
    const folder3 = await insertFolder(workspace.id, { name: 'Folder 3', parentFolderId: folder2.id })
    const unrelated = await insertFolder(workspace.id, { name: 'Unrelated' })
    const note1 = await insertNote(workspace.id, { name: 'Note 1', parentFolderId: folder1.id })
    const note2 = await insertNote(workspace.id, { name: 'Note 2', parentFolderId: folder2.id })
    const note3 = await insertNote(workspace.id, { name: 'Note 3', parentFolderId: folder3.id })
    const hidden = await insertNote(workspace.id, { name: 'Hidden', parentFolderId: unrelated.id })

    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder1.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder2.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    const view = await getWorkspaceView(shared.id, workspace.id)

    expect(view.folders.map((folder) => ({ id: folder.id, parentFolderId: folder.parentFolderId }))).toEqual([
      { id: folder1.id, parentFolderId: null },
      { id: folder2.id, parentFolderId: folder1.id },
      { id: folder3.id, parentFolderId: folder2.id },
    ])
    const notesById = new Map(view.notes.map((note) => [note.id, note]))
    expect(view.notes.map((note) => note.id).sort()).toEqual([note1.id, note2.id, note3.id].sort())
    expect(view.notes.map((note) => note.id)).not.toContain(hidden.id)
    expect(view.folders.map((folder) => folder.id)).not.toContain(unrelated.id)
    expect(notesById.get(note1.id)?.permissions.canEditContent).toBe(false)
    expect(notesById.get(note1.id)?.permissions.canDuplicate).toBe(false)
    expect(notesById.get(note2.id)?.permissions.canEditContent).toBe(true)
    expect(notesById.get(note2.id)?.permissions.canDuplicate).toBe(true)
    expect(notesById.get(note3.id)?.permissions.canEditContent).toBe(true)
    expect(notesById.get(note3.id)?.permissions.canDuplicate).toBe(true)
  })

  it('keeps stronger ancestor share access when a nested folder has a weaker share', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('overlap-weaker-child') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder1 = await insertFolder(workspace.id, { name: 'Folder 1' })
    const folder2 = await insertFolder(workspace.id, { name: 'Folder 2', parentFolderId: folder1.id })
    const note = await insertNote(workspace.id, { name: 'Nested note', parentFolderId: folder2.id })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder1.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder2.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const view = await getWorkspaceView(shared.id, workspace.id)
    const projectedNote = view.notes.find((candidate) => candidate.id === note.id)

    expect(projectedNote?.permissions.canEditContent).toBe(true)
    expect(projectedNote?.permissions.canDuplicate).toBe(true)
  })

  it('requires editable parent folder access to duplicate shared notes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('duplicate-shared') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenParent = await insertFolder(workspace.id, { name: 'Hidden parent' })
    const editableParent = await insertFolder(workspace.id, { name: 'Editable parent' })
    const editableChild = await insertFolder(workspace.id, { name: 'Editable child', parentFolderId: editableParent.id })
    const viewOnlyParent = await insertFolder(workspace.id, { name: 'View-only parent' })
    const directNote = await insertNote(workspace.id, {
      name: 'Direct note',
      parentFolderId: hiddenParent.id,
    })
    const folderNote = await insertNote(workspace.id, {
      name: 'Folder note',
      parentFolderId: editableParent.id,
    })
    const nestedFolderNote = await insertNote(workspace.id, {
      name: 'Nested folder note',
      parentFolderId: editableChild.id,
    })
    const viewOnlyParentNote = await insertNote(workspace.id, {
      name: 'View-only parent note',
      parentFolderId: viewOnlyParent.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: directNote.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: editableParent.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: viewOnlyParentNote.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: viewOnlyParent.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const view = await getWorkspaceView(shared.id, workspace.id)
    const notesById = new Map(view.notes.map((note) => [note.id, note]))

    expect(notesById.get(directNote.id)?.parentFolderId).toBeNull()
    expect(notesById.get(directNote.id)?.permissions.canDuplicate).toBe(false)
    expect(notesById.get(folderNote.id)?.parentFolderId).toBe(editableParent.id)
    expect(notesById.get(folderNote.id)?.permissions.canDuplicate).toBe(true)
    expect(notesById.get(nestedFolderNote.id)?.parentFolderId).toBe(editableChild.id)
    expect(notesById.get(nestedFolderNote.id)?.permissions.canDuplicate).toBe(true)
    expect(notesById.get(viewOnlyParentNote.id)?.parentFolderId).toBe(viewOnlyParent.id)
    expect(notesById.get(viewOnlyParentNote.id)?.permissions.canDuplicate).toBe(false)
    await expect(duplicateNoteForUser(shared.id, directNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
    await expect(duplicateNoteForUser(shared.id, viewOnlyParentNote.id, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
    await expect(duplicateNoteForUser(shared.id, folderNote.id, workspace.id)).resolves.toMatchObject({
      name: 'Folder note 1',
      parentFolderId: editableParent.id,
    })
    await expect(duplicateNoteForUser(shared.id, nestedFolderNote.id, workspace.id)).resolves.toMatchObject({
      name: 'Nested folder note 1',
      parentFolderId: editableChild.id,
    })
  })

  it('applies public shares to authenticated non-members without granting writes above access level', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const visitor = await insertUser({ email: `${id('visitor')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('public-share') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const readable = await getNoteForUser(visitor.id, note.id, workspace.id)
    expect(readable.id).toBe(note.id)
    expect(readable.permissions.canEditContent).toBe(false)
    expect(readable.permissions.canRename).toBe(false)
    await expect(getCollabSessionData(visitor.id, note.id)).resolves.toMatchObject({ locked: true })

    await expect(updateNoteContentForUser(visitor.id, note.id, '# Changed', workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('does not allow comment-only users to edit note content or join writable collab', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const commenter = await insertUser({ email: `${id('commenter')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('comment-only') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: commenter.id,
      accessLevel: 'comment',
      createdByUserId: owner.id,
    })

    const readable = await getNoteForUser(commenter.id, note.id, workspace.id)
    expect(readable.permissions.canEditContent).toBe(false)
    await expect(getCollabSessionData(commenter.id, note.id)).resolves.toMatchObject({ locked: true })
    await expect(updateNoteContentForUser(commenter.id, note.id, '# Changed', workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('allows comment access to create comments but keeps view access read-only', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const commenter = await insertUser({ email: `${id('commenter')}@example.com` })
    const viewer = await insertUser({ email: `${id('viewer')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('comments') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: commenter.id,
      accessLevel: 'comment',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: viewer.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const thread = await createCommentThreadForUser(commenter.id, workspace.id, note.id, {
      anchorStart: 'start',
      anchorEnd: 'end',
      body: 'Looks good',
      createdText: 'selected text',
    })
    expect(thread.messages).toHaveLength(1)

    await expect(listCommentThreadsForUser(viewer.id, workspace.id, note.id)).resolves.toHaveLength(1)
    await expect(createCommentMessageForUser(viewer.id, workspace.id, note.id, thread.id, 'Reply')).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })

  it('marks direct shares ignored when the grantee is already a workspace member', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const member = await insertUser({ email: `${id('member')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('ignored-share') })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, member.id, 'member')
    const note = await insertNote(workspace.id)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: member.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const view = await listSharesForUser(owner.id, workspace.id, 'note', note.id)

    expect(view.shares).toHaveLength(1)
    expect(view.shares[0]).toMatchObject({
      granteeId: member.id,
      accessLevel: 'view',
      ignored: true,
    })
  })

  it('does not persist collab changes without a known editable actor', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const viewer = await insertUser({ email: `${id('viewer')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('collab-view') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { content: '# Original' })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      granteeType: 'user',
      granteeId: viewer.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Changed')

    await flushDocState(note.id, doc)
    await flushDocState(note.id, doc, [
      {
        userId: viewer.id,
        firstSeenAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      },
    ])

    const persisted = await db.query.notes.findFirst({
      where: eq(notes.id, note.id),
      columns: { content: true },
    })

    expect(persisted?.content).toBe('# Original')
  })

  it('creates one personal workspace and initial note for simultaneous first sign-ins', async () => {
    const owner = await insertUser()
    const [first, second] = await Promise.all([
      getOrCreateWorkspaceForUser(owner.id), getOrCreateWorkspaceForUser(owner.id),
    ])
    expect(second.id).toBe(first.id)
    expect(await db.query.notes.findMany({ where: eq(notes.workspaceId, first.id) })).toHaveLength(1)
  })

  it('never adopts another member’s personal workspace as the default', async () => {
    const owner = await insertUser()
    const invited = await insertUser()
    const workspace = await insertWorkspace(owner.id, { default: true })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertMember(workspace.id, invited.id, 'member')
    const personal = await getOrCreateWorkspaceForUser(invited.id)
    expect(personal.createdByUserId).toBe(invited.id)
    expect(personal.id).not.toBe(workspace.id)
  })

  it('does not rename someone else’s workspace through a stale account pointer', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id, { default: true })
    await insertMember(workspace.id, owner.id, 'owner')
    const invited = await insertUser({ defaultWorkspaceId: workspace.id })
    await insertMember(workspace.id, invited.id, 'member')
    await expect(updateProfileForUser(invited.id, { name: 'Guest', handle: 'fresh-handle' }))
      .rejects.toMatchObject({ status: 409 })
    expect((await getOrCreateWorkspaceForUser(owner.id)).handle).toBe(workspace.handle)
  })

  it('keeps full-workspace invites pending without blocking sign-in or unrelated invitations', async () => {
    const owner = await insertUser()
    const invited = await insertUser()
    const full = await insertWorkspace(owner.id)
    const available = await insertWorkspace(owner.id)
    const invite = async (workspaceId: string) => {
      await insertMember(workspaceId, owner.id, 'owner')
      return insertInvite({
        workspaceId, resourceType: 'workspace', resourceId: workspaceId, email: invited.email,
        accessLevel: 'member', invitedByUserId: owner.id,
      })
    }
    const blocked = await invite(full.id)
    await invite(available.id)
    const original = deployment.checkCapacity
    try {
      deployment.checkCapacity = async (_reader, workspaceId) => {
        if (workspaceId === full.id) throw new ApiError(409, 'Add seats')
      }
      await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 1 })
      expect(await db.query.invites.findMany({ where: eq(invites.email, invited.email) })).toMatchObject([{ id: blocked.id }])
      await expect(claimPendingInviteForUser(blocked.id, invited.id)).rejects.toMatchObject({ status: 409 })
    } finally {
      deployment.checkCapacity = original
    }
    await expect(claimPendingInviteForUser(blocked.id, invited.id)).resolves.toMatchObject({ destinationPath: '/' + full.handle })
  })

  it('returns to the accepted invitation only while its own membership or share still exists', async () => {
    const owner = await insertUser()
    const invited = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    const common = { workspaceId: workspace.id, email: invited.email, invitedByUserId: owner.id }
    const direct = await insertInvite({ ...common, resourceType: 'note', resourceId: note.id, accessLevel: 'view' })
    const member = await insertInvite({ ...common, resourceType: 'workspace', resourceId: workspace.id, accessLevel: 'member' })
    await materializePendingInvitesForUser(invited.id)
    expect(await claimedInviteDestination(direct.id, invited.id)).toBe(`/${workspace.handle}/notes/${note.id}`)
    expect(await claimedInviteDestination(member.id, invited.id)).toBe('/' + workspace.handle)
    expect(await claimedInviteDestination(direct.id, owner.id)).toBeNull()
    expect(await claimedInviteDestination(member.id, owner.id)).toBeNull()
    await db.delete(shares).where(eq(shares.granteeId, invited.id))
    await db.delete(members).where(eq(members.userId, invited.id))
    expect(await claimedInviteDestination(direct.id, invited.id)).toBeNull()
    expect(await claimedInviteDestination(member.id, invited.id)).toBeNull()
  })

  it('materializes pending workspace and resource invites idempotently', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const invited = await insertUser({ email: `${id('invited')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('pending') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)

    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'workspace',
      resourceId: workspace.id,
      email: invited.email,
      accessLevel: 'member',
      invitedByUserId: owner.id,
    })
    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      email: invited.email,
      accessLevel: 'edit',
      invitedByUserId: owner.id,
    })

    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 2 })
    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 0 })
    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'workspace',
      resourceId: workspace.id,
      email: invited.email,
      accessLevel: 'member',
      invitedByUserId: owner.id,
    })
    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      email: invited.email,
      accessLevel: 'comment',
      invitedByUserId: owner.id,
      // A renewed invitation postdates the first grant, even under a coarse test clock.
      updatedAt: new Date(Date.now() + 1000).toISOString(),
      expiresAt: '2999-01-01T00:00:00.000Z',
    })
    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 2 })

    const [memberRows, shareRows, pendingInvites] = await Promise.all([
      db.query.members.findMany({
        where: eq(members.userId, invited.id),
      }),
      db.query.shares.findMany({
        where: eq(shares.resourceId, note.id),
      }),
      db.query.invites.findMany({
        where: eq(invites.email, invited.email),
      }),
    ])

    expect(memberRows).toHaveLength(1)
    expect(memberRows[0]?.userId).toBe(invited.id)
    expect(shareRows).toHaveLength(1)
    expect(shareRows[0]).toMatchObject({ granteeId: invited.id, accessLevel: 'comment' })
    expect(pendingInvites).toEqual([])
  })

  it('updates a materialized invite by email after the pending invite row is gone', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const invited = await insertUser({ email: `${id('invited')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('materialized-share-update') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)

    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: note.id,
      email: invited.email,
      accessLevel: 'view',
      invitedByUserId: owner.id,
    })
    await materializePendingInvitesForUser(invited.id)

    const view = await upsertUserShareForUser(owner.id, workspace.id, 'note', note.id, {
      email: invited.email,
      accessLevel: 'comment',
    })
    const share = await db.query.shares.findFirst({
      where: and(eq(shares.resourceId, note.id), eq(shares.granteeId, invited.id)),
    })
    const pendingInvites = await db.query.invites.findMany({
      where: eq(invites.email, invited.email),
    })

    expect(sendEmail).not.toHaveBeenCalled()
    const queued = await db.query.jobs.findMany({ where: eq(jobs.type, 'notification.deliver') })
    expect(queued.filter(job => job.payload.shareId === share?.id).map(job => job.payload))
      .toEqual([{ kind: 'share', shareId: share?.id, email: false }])
    expect(view.shares).toEqual([
      expect.objectContaining({
        granteeId: invited.id,
        accessLevel: 'comment',
      }),
    ])
    expect(share).toMatchObject({ accessLevel: 'comment' })
    expect(pendingInvites).toEqual([])
  })

  it('retries mail without duplicating inbox rows and stops after revocation', async () => {
    const owner = await insertUser()
    const recipient = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)
    await grantResourceAccessByEmail({
      workspaceId: workspace.id, resourceType: 'note', resourceId: note.id, email: recipient.email,
      accessLevel: 'view', invitedByUserId: owner.id,
    })
    const share = await db.query.shares.findFirst({ where: eq(shares.resourceId, note.id) })
    const queued = await db.query.jobs.findMany({ where: eq(jobs.type, 'notification.deliver') })
    const job = queued.find(row => row.payload.shareId === share?.id)
    if (!job || !share) throw new Error('Missing share delivery')
    const [lease] = await db.update(jobs).set({
      status: 'running', attempts: 1, lockedBy: 'test', lockedUntil: new Date(Date.now() + 60000).toISOString(),
    }).where(eq(jobs.id, job.id)).returning()
    const mail = vi.mocked(sendEmail)
    mail.mockClear().mockRejectedValueOnce(new Error('Unavailable'))
    await expect(deliverNotification(lease)).rejects.toThrow('Unavailable')
    await deliverNotification(lease)
    expect(mail.mock.calls.map(([message]) => message.idempotencyKey)).toEqual([job.id, job.id])
    const deliveries = await db.query.notifications.findMany({ where: eq(notifications.userId, recipient.id) })
    expect(deliveries).toHaveLength(1)
    const path = deliveries[0].actionUrl!
    expect(mail.mock.calls[0][0].text).toContain(path)
    await db.update(workspaces).set({ handle: id('renamed') }).where(eq(workspaces.id, workspace.id))
    const [, address, section, destination] = path.split('/')
    expect([section, destination]).toEqual(['notes', note.id])
    await expect(resolveWorkspaceHandleForUser(recipient.id, address)).resolves.toMatchObject({ id: workspace.id })
    await db.delete(shares).where(eq(shares.id, share.id))
    await expect(resolveWorkspaceHandleForUser(recipient.id, address)).rejects.toMatchObject({ status: 404 })
    await deliverNotification(lease)
    expect(mail).toHaveBeenCalledTimes(2)
    mail.mockClear()
  })

  it('materializes valid pending invites while deleting expired rows for the same email', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const invited = await insertUser({ email: `${id('mixed-expiry')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('mixed-expiry') })
    await insertMember(workspace.id, owner.id, 'owner')
    const validNote = await insertNote(workspace.id, { name: 'Valid invite' })
    const expiredNote = await insertNote(workspace.id, { name: 'Expired invite' })

    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: validNote.id,
      email: invited.email,
      accessLevel: 'comment',
      invitedByUserId: owner.id,
    })
    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: expiredNote.id,
      email: invited.email,
      accessLevel: 'edit',
      invitedByUserId: owner.id,
      expiresAt: '2000-01-01T00:00:00.000Z',
    })

    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 1 })
    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 0 })

    const [validShare, expiredShare, pendingInvites] = await Promise.all([
      db.query.shares.findFirst({
        where: and(eq(shares.resourceId, validNote.id), eq(shares.granteeId, invited.id)),
      }),
      db.query.shares.findFirst({
        where: and(eq(shares.resourceId, expiredNote.id), eq(shares.granteeId, invited.id)),
      }),
      db.query.invites.findMany({
        where: eq(invites.email, invited.email),
      }),
    ])

    expect(validShare).toMatchObject({ accessLevel: 'comment' })
    expect(expiredShare).toBeUndefined()
    expect(pendingInvites).toEqual([])
  })

  it('removes expired pending invites without granting access', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const invited = await insertUser({ email: `${id('expired')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('expired') })
    await insertMember(workspace.id, owner.id, 'owner')

    await insertInvite({
      workspaceId: workspace.id,
      resourceType: 'workspace',
      resourceId: workspace.id,
      email: invited.email,
      accessLevel: 'member',
      invitedByUserId: owner.id,
      expiresAt: '2000-01-01T00:00:00.000Z',
    })

    await expect(materializePendingInvitesForUser(invited.id)).resolves.toEqual({ ok: true, count: 0 })

    const member = await db.query.members.findFirst({
      where: and(eq(members.workspaceId, workspace.id), eq(members.userId, invited.id)),
    })
    const pendingInvites = await db.query.invites.findMany({
      where: eq(invites.email, invited.email),
    })

    expect(member).toBeUndefined()
    expect(pendingInvites).toEqual([])
  })

  it('handles concurrent direct share grants for the same existing user', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('race') })
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id)

    await Promise.all([
      grantResourceAccessByEmail({
        workspaceId: workspace.id,
        resourceType: 'note',
        resourceId: note.id,
        email: shared.email,
        accessLevel: 'view',
        invitedByUserId: owner.id,
      }),
      grantResourceAccessByEmail({
        workspaceId: workspace.id,
        resourceType: 'note',
        resourceId: note.id,
        email: shared.email,
        accessLevel: 'edit',
        invitedByUserId: owner.id,
      }),
    ])

    const rows = await db.query.shares.findMany({ where: eq(shares.resourceId, note.id) })
    expect(rows).toHaveLength(1)
    expect(['view', 'edit']).toContain(rows[0]?.accessLevel)
  })

  it('denies moving shared editable notes to workspace root', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('move-root') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    const note = await insertNote(workspace.id, { parentFolderId: folder.id })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: folder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'edit',
      createdByUserId: owner.id,
    })

    await expect(moveNoteForUser(shared.id, note.id, null, workspace.id)).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404)
      return true
    })
  })
})
