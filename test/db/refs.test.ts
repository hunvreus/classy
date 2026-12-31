import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { and, eq, sql } from 'drizzle-orm'

import { db, closeDatabase } from '@/db'
import { events, files, folders, jobs, notes, noteStates, noteVersions, refs } from '@/db/app-schema'
import { userActorRef } from '@/server/actors'
import { ApiError } from '@/server/api-error'
import * as live from '@/server/collab/invalidation'
import { flushDocState, loadOrCreateDocState } from '@/server/collab/state'
import { drainJobs } from '@/server/jobs/runner'
import { subscribeWorkspaceEvents } from '@/server/workspace/events'
import * as indexing from '@/server/refs/indexing'
import { applyNoteRewrite } from '@/server/refs/rewrite'
import { listNoteRefsForUser, reindexNoteRefs, reconcileTargetRefs } from '@/server/refs/service'
import { listFileRefsForUser, renameFileForUser } from '@/server/files/service'
import { deleteFolderForUser, moveFolderForUser, renameFolderForUser, restoreFolderForUser } from '@/server/workspace/folder'
import { deleteNoteForUser, moveNoteForUser, restoreNoteForUser, updateNoteContentForUser } from '@/server/workspace/note'
import { updateWorkspaceSettingsForUser } from '@/server/workspace/settings'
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

const runDbTests = process.env.RUN_DB_TESTS === '1'
const describeDb = runDbTests ? describe : describe.skip

async function retryRepair(id: string) {
  const read = () => db.query.jobs.findFirst({ where: eq(jobs.id, id) })
  expect(await read()).toMatchObject({ status: 'queued', attempts: 1 })
  await db.update(jobs).set({ runAt: new Date(0).toISOString() }).where(eq(jobs.id, id))
  await drainJobs(1, false)
  expect(await read()).toBeUndefined()
}

describeDb('refs database integration', () => {
  beforeAll(() => {
    const database = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)
    if (!database.endsWith('_test')) {
      throw new Error(`Refusing to run DB tests against non-test database "${database}"`)
    }
  })

  afterAll(async () => {
    await closeDatabase()
  })

  it('preserves unchanged link rows and only refreshes affected notes on a body edit', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const first = await insertNote(workspace.id, { name: 'First' })
    const second = await insertNote(workspace.id, { name: 'Second' })
    const source = await insertNote(workspace.id, { name: 'Post', content: '# Post\n\n[[First]]' })
    await reindexNoteRefs(source)
    const read = () => db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    const initial = await read()
    expect(initial?.targetId).toBe(first.id)
    const notifications = vi.fn()
    const stop = subscribeWorkspaceEvents(workspace.id, notifications)
    try {
      const save = (text: string) => updateNoteContentForUser(owner.id, source.id, text, workspace.id)
      await save(source.content + ' text')
      expect(await read()).toEqual(initial)
      expect(notifications).toHaveBeenCalledExactlyOnceWith({
        type: 'entry.content', workspaceId: workspace.id, noteId: source.id, updatedAt: expect.any(String),
      })

      notifications.mockClear()
      await save('# Post\n\n[[Second]]')
      expect((await read())?.targetId).toBe(second.id)
      expect(notifications).toHaveBeenCalledWith({
        type: 'refs.invalidate', workspaceId: workspace.id, noteIds: expect.arrayContaining([source.id, first.id, second.id]),
      })
      expect(notifications).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'entries.invalidate' }))

      await save('# Renamed\n\n[[Second]]')
      expect(notifications).toHaveBeenCalledWith({ type: 'entries.invalidate', workspaceId: workspace.id, noteId: source.id })
    } finally {
      stop()
    }
  })

  it('moves link offsets in place without invalidating unchanged destinations', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    await insertNote(workspace.id, { name: 'Target' })
    const body = '[[Target]] and [[Target#Section|alias]] plus ![[Missing]]'
    const source = await insertNote(workspace.id, { name: 'Post', content: '# Post\n\n' + body })
    await reindexNoteRefs(source)
    const read = () => db.query.refs.findMany({
      where: eq(refs.sourceNoteId, source.id),
      orderBy: (table, { asc }) => [asc(table.anchorStart)],
    })
    const initial = await read()
    expect(initial).toHaveLength(3)
    const events = vi.fn()
    const stop = subscribeWorkspaceEvents(workspace.id, events)
    try {
      const text = '# Post\n\n🙂 ' + body.replace(' and ', ' moved before ').replace(' plus ', ' ')
      await updateNoteContentForUser(owner.id, source.id, text, workspace.id)
      const moved = await read()
      expect(moved.map(row => row.id)).toEqual(initial.map(row => row.id))
      expect(moved.map(row => row.targetId)).toEqual(initial.map(row => row.targetId))
      expect(moved.map(row => row.anchorStart)).toEqual([text.indexOf('Target'), text.lastIndexOf('Target'), text.indexOf('Missing')])
      for (const row of moved) expect(text.slice(row.anchorStart, row.anchorEnd)).toBe(row.rawHref)
      expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'refs.invalidate' }))
    } finally {
      stop()
    }
  })

  it('keeps folder precedence, aliases and file paths when narrowing new link targets', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Team' })
    const root = await insertNote(workspace.id, { name: 'Plan' })
    const local = await insertNote(workspace.id, { name: 'Plan', parentFolderId: folder.id })
    const file = await insertFile(workspace.id, { name: 'My file.png', path: 'Team/My file.png', parentFolderId: folder.id })
    const unicode = await insertNote(workspace.id, { name: 'Été' })
    const source = await insertNote(workspace.id, { name: 'Post', content: '# Post', parentFolderId: folder.id })
    const read = () => db.query.refs.findMany({
      where: eq(refs.sourceNoteId, source.id),
      orderBy: (table, { asc }) => [asc(table.anchorStart)],
    })
    const body = '# Post\n\n[[plan.MD]] [[../Plan]] [[/Team/Plan]] ![file](My%20file.png) [[missing]] [site](https://example.org/a#b)'
    await updateNoteContentForUser(owner.id, source.id, body, workspace.id)
    const rows = await read()
    expect(rows.map(row => row.targetId)).toEqual([local.id, root.id, local.id, file.id, null, null])
    expect(rows[4]).toMatchObject({ targetType: 'unresolved', resolvedPath: 'Team/missing' })
    expect(rows[5]).toMatchObject({ targetType: 'external', rawHref: 'https://example.org/a#b' })
    await updateNoteContentForUser(owner.id, source.id, body + ' [[été]]', workspace.id)
    expect((await read()).map(row => row.targetId)).toEqual([...rows.map(row => row.targetId), unicode.id])
  })

  it('replaces outbound refs across multiple D1 insert batches', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-batch') })
    const content = Array.from({ length: 25 }, (_, i) => `[[Page ${i}]]`).join(' ')
    const note = await insertNote(workspace.id, { name: 'Source', content })
    const read = () => db.select().from(refs).where(eq(refs.sourceNoteId, note.id))
    await reindexNoteRefs(note)
    expect(await read()).toHaveLength(25)
    await db.update(notes).set({ content: '[[New]]' }).where(eq(notes.id, note.id))
    await reindexNoteRefs(note)
    expect(await read()).toHaveLength(1)
  })

  it('reindexes refs after Yjs flushes note content', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-yjs') })
    await insertMember(workspace.id, owner.id, 'owner')
    const target = await insertNote(workspace.id, { name: 'Target' })
    const source = await insertNote(workspace.id, { name: 'Source', content: '# Source' })
    const doc = new Y.Doc()
    doc.getText('content').insert(0, '[[Target]]')

    await flushDocState(source.id, doc, [{
      userId: owner.id,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    }])

    const row = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.targetId, target.id)),
    })
    expect(row).toMatchObject({
      targetType: 'note',
      rawHref: 'Target',
      resolvedPath: 'Target',
    })
  })

  it('does not dirty note rows for forced no-op Yjs flushes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-yjs-noop') })
    await insertMember(workspace.id, owner.id, 'owner')
    const source = await insertNote(workspace.id, { name: 'Source', content: '# Source' })
    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Source')

    const result = await flushDocState(source.id, doc, [{
      userId: owner.id,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    }], [], { forceVersion: true, trigger: 'close' })

    const row = await db.query.notes.findFirst({
      where: eq(notes.id, source.id),
      columns: { updatedAt: true },
    })
    expect(result).toEqual({ changed: false, versionId: null })
    expect(row?.updatedAt).toBe(source.updatedAt)
  })

  it('does not expose backlinks from source notes hidden from a sharee', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-hidden-backlinks') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden sources' })
    const target = await insertNote(workspace.id, { name: 'Shared target' })
    const source = await insertNote(workspace.id, {
      name: 'Hidden source',
      parentFolderId: hiddenFolder.id,
      content: 'See [[Shared target]]',
    })
    await reindexNoteRefs(source)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: target.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const [memberRefs, sharedRefs] = await Promise.all([
      listNoteRefsForUser(owner.id, workspace.id, target.id),
      listNoteRefsForUser(shared.id, workspace.id, target.id),
    ])

    expect(memberRefs.backlinks).toHaveLength(1)
    expect(memberRefs.backlinks[0]?.note).toMatchObject({
      id: source.id,
      name: 'Hidden source',
      path: 'Hidden sources',
    })
    expect(sharedRefs.backlinks).toHaveLength(0)

    const projected = JSON.stringify(sharedRefs)
    expect(projected).not.toContain(source.id)
    expect(projected).not.toContain(hiddenFolder.id)
    expect(projected).not.toContain('Hidden source')
    expect(projected).not.toContain('Hidden sources')
  })

  it('uses projected backlink paths for shared folders under hidden ancestors', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-safe-backlink-path') })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, { name: 'Secret' })
    const visibleFolder = await insertFolder(workspace.id, {
      name: 'Visible',
      parentFolderId: hiddenRoot.id,
    })
    const file = await insertFile(workspace.id, {
      name: 'diagram.png',
      path: 'Secret/Visible/diagram.png',
      parentFolderId: visibleFolder.id,
      createdByUserId: owner.id,
    })
    const target = await insertNote(workspace.id, { name: 'Shared target' })
    const source = await insertNote(workspace.id, {
      name: 'Visible source',
      parentFolderId: visibleFolder.id,
      content: 'See [[Shared target]] and ![[diagram.png]]',
    })
    await reindexNoteRefs(source)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: target.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: visibleFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const [memberRefs, sharedRefs] = await Promise.all([
      listNoteRefsForUser(owner.id, workspace.id, target.id),
      listNoteRefsForUser(shared.id, workspace.id, target.id),
    ])

    expect(memberRefs.backlinks[0]?.note.path).toBe('Secret/Visible')
    expect(sharedRefs.backlinks[0]?.note.path).toBe('Visible')
    expect(sharedRefs.backlinks[0]?.refs[0]?.target).toMatchObject({ id: target.id, name: target.name })
    const fileRefs = await listFileRefsForUser(shared.id, workspace.id, file.id)
    expect(fileRefs.backlinks).toMatchObject([{
      note: { id: source.id, path: 'Visible' },
      refs: [{ resolvedPath: 'Visible/diagram.png', target: { id: file.id, name: file.name } }],
    }])
    expect(fileRefs.outbound).toEqual([])

    const projected = JSON.stringify([sharedRefs, fileRefs])
    expect(projected).not.toContain(hiddenRoot.id)
    expect(projected).not.toContain('Secret/Visible')
  })

  it('keeps grouped backlink refs scoped to each visible source note', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-grouped-backlinks') })
    await insertMember(workspace.id, owner.id, 'owner')
    const sharedFolder = await insertFolder(workspace.id, { name: 'Shared sources' })
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Hidden sources' })
    const target = await insertNote(workspace.id, { name: 'Target' })
    const firstSource = await insertNote(workspace.id, {
      name: 'First source',
      parentFolderId: sharedFolder.id,
      content: 'One [[Target]] and two [[Target]]',
    })
    const secondSource = await insertNote(workspace.id, {
      name: 'Second source',
      parentFolderId: sharedFolder.id,
      content: 'Alpha [[Target]] and beta [[Target]]',
    })
    const hiddenSource = await insertNote(workspace.id, {
      name: 'Hidden source',
      parentFolderId: hiddenFolder.id,
      content: 'Hidden [[Target]] and hidden again [[Target]]',
    })
    await Promise.all([
      reindexNoteRefs(firstSource),
      reindexNoteRefs(secondSource),
      reindexNoteRefs(hiddenSource),
    ])
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: target.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: sharedFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'comment',
      createdByUserId: owner.id,
    })

    const sharedRefs = await listNoteRefsForUser(shared.id, workspace.id, target.id)
    const backlinksByNoteId = new Map(sharedRefs.backlinks.map((backlink) => [backlink.note.id, backlink]))

    expect(sharedRefs.backlinks.map((backlink) => backlink.note.id).sort()).toEqual([
      firstSource.id,
      secondSource.id,
    ].sort())
    expect(backlinksByNoteId.get(firstSource.id)?.refs).toHaveLength(2)
    expect(backlinksByNoteId.get(firstSource.id)?.refs.every((ref) => ref.rawHref === 'Target')).toBe(true)
    expect(backlinksByNoteId.get(secondSource.id)?.refs).toHaveLength(2)
    expect(backlinksByNoteId.get(secondSource.id)?.refs.every((ref) => ref.rawHref === 'Target')).toBe(true)
    expect(backlinksByNoteId.has(hiddenSource.id)).toBe(false)

    const projected = JSON.stringify(sharedRefs)
    expect(projected).not.toContain(hiddenSource.id)
    expect(projected).not.toContain('Hidden source')
    expect(projected).not.toContain(hiddenFolder.id)
  })

  it('includes backlinks visible through public note shares', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-public-backlinks') })
    await insertMember(workspace.id, owner.id, 'owner')
    const target = await insertNote(workspace.id, { name: 'Public target' })
    const source = await insertNote(workspace.id, {
      name: 'Public source',
      content: 'See [[Public target]]',
    })
    await reindexNoteRefs(source)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: target.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: source.id,
      granteeType: 'public',
      granteeId: '*',
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const sharedRefs = await listNoteRefsForUser(shared.id, workspace.id, target.id)

    expect(sharedRefs.backlinks).toHaveLength(1)
    expect(sharedRefs.backlinks[0]?.note).toMatchObject({
      id: source.id,
      name: 'Public source',
      path: '',
      url: `/${workspace.handle}/notes/${source.id}`,
    })
  })

  it('does not enrich hidden outbound ref targets for directly shared notes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-shared-hidden-target'),
      config: { links: { path: 'shortest', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenFolder = await insertFolder(workspace.id, { name: 'Clients' })
    const target = await insertNote(workspace.id, {
      name: 'Budget',
      parentFolderId: hiddenFolder.id,
      content: '# Budget',
    })
    const visibleTarget = await insertNote(workspace.id, {
      name: 'Published',
      content: '# Published',
    })
    const hiddenFile = await insertFile(workspace.id, {
      name: 'secret.png',
      path: 'Clients/secret.png',
      parentFolderId: hiddenFolder.id,
      createdByUserId: owner.id,
    })
    const source = await insertNote(workspace.id, {
      name: 'Shared source',
      content: 'See [[Budget]], [[Published]], and ![[secret.png]]',
    })
    await reindexNoteRefs(source)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: source.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: visibleTarget.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const [memberRefs, sharedRefs] = await Promise.all([
      listNoteRefsForUser(owner.id, workspace.id, source.id),
      listNoteRefsForUser(shared.id, workspace.id, source.id),
    ])
    const memberByHref = new Map(memberRefs.outbound.map((ref) => [ref.rawHref, ref]))
    const sharedByHref = new Map(sharedRefs.outbound.map((ref) => [ref.rawHref, ref]))

    expect(memberByHref.get('Budget')).toMatchObject({
      rawHref: 'Budget',
      resolvedPath: 'Clients/Budget',
      target: {
        id: target.id,
        name: 'Budget',
        type: 'note',
        url: `/${workspace.handle}/notes/${target.id}`,
      },
    })
    expect(memberByHref.get('secret.png')).toMatchObject({
      rawHref: 'secret.png',
      resolvedPath: 'Clients/secret.png',
      target: {
        id: hiddenFile.id,
        name: 'secret.png',
        type: 'file',
        url: `/api/workspaces/${workspace.id}/files/${hiddenFile.id}/content`,
      },
    })
    expect(sharedByHref.get('Budget')).toMatchObject({
      rawHref: 'Budget',
      resolvedPath: null,
      target: {
        id: 'Budget',
        name: 'Budget',
        type: 'unresolved',
        url: null,
      },
    })
    expect(sharedByHref.get('Published')).toMatchObject({
      rawHref: 'Published',
      resolvedPath: 'Published',
      target: {
        id: visibleTarget.id,
        name: 'Published',
        type: 'note',
        url: `/${workspace.handle}/notes/${visibleTarget.id}`,
      },
    })
    expect(sharedByHref.get('secret.png')).toMatchObject({
      rawHref: 'secret.png',
      resolvedPath: null,
      target: {
        id: 'secret.png',
        name: 'secret.png',
        type: 'unresolved',
        url: null,
      },
    })

    const projected = JSON.stringify(sharedRefs)
    expect(projected).not.toContain(target.id)
    expect(projected).not.toContain(hiddenFile.id)
    expect(projected).not.toContain(hiddenFolder.id)
    expect(projected).not.toContain('Clients')
    expect(projected).not.toContain(`/${workspace.handle}/notes/${target.id}`)
    expect(projected).not.toContain(`/api/workspaces/${workspace.id}/files/${hiddenFile.id}/content`)
  })

  it('uses projected resolved paths for visible refs under hidden ancestors', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const shared = await insertUser({ email: `${id('shared')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-safe-resolved-path'),
      config: { links: { path: 'absolute', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const hiddenRoot = await insertFolder(workspace.id, { name: 'Secret' })
    const visibleFolder = await insertFolder(workspace.id, {
      name: 'Visible',
      parentFolderId: hiddenRoot.id,
    })
    const target = await insertNote(workspace.id, {
      name: 'Budget',
      parentFolderId: visibleFolder.id,
    })
    const source = await insertNote(workspace.id, {
      name: 'Shared source',
      content: 'See [[Secret/Visible/Budget]]',
    })
    await reindexNoteRefs(source)
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'note',
      resourceId: source.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })
    await insertShare({
      workspaceId: workspace.id,
      resourceType: 'folder',
      resourceId: visibleFolder.id,
      granteeType: 'user',
      granteeId: shared.id,
      accessLevel: 'view',
      createdByUserId: owner.id,
    })

    const [memberRefs, sharedRefs] = await Promise.all([
      listNoteRefsForUser(owner.id, workspace.id, source.id),
      listNoteRefsForUser(shared.id, workspace.id, source.id),
    ])

    expect(memberRefs.outbound[0]).toMatchObject({
      rawHref: 'Secret/Visible/Budget',
      resolvedPath: 'Secret/Visible/Budget',
    })
    expect(sharedRefs.outbound[0]).toMatchObject({
      rawHref: 'Secret/Visible/Budget',
      resolvedPath: 'Visible/Budget',
      target: {
        id: target.id,
        name: 'Budget',
        type: 'note',
        url: `/${workspace.handle}/notes/${target.id}`,
      },
    })

    const projected = JSON.stringify(sharedRefs)
    expect(projected).not.toContain(hiddenRoot.id)
    expect(sharedRefs.outbound[0]?.resolvedPath).not.toBe('Secret/Visible/Budget')
  })

  it('expands existing shortest refs when a new target makes the basename ambiguous', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-shortest'),
      config: { links: { path: 'shortest', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Nested' })
    await insertNote(workspace.id, { name: 'Target', parentFolderId: folder.id })
    const source = await insertNote(workspace.id, { name: 'Source', content: 'See [[Target]]' })
    await reindexNoteRefs(source)

    await insertFile(workspace.id, {
      name: 'Target',
      path: 'Target',
      createdByUserId: owner.id,
    })
    await reconcileTargetRefs({ actor: userActorRef(owner.id), workspaceId: workspace.id, aliases: ['Target'] })

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('See [[Nested/Target]]')
    const event = await db.query.events.findFirst({
      where: and(eq(events.workspaceId, workspace.id), eq(events.type, 'ref.rewritten')),
    })
    expect(event).toMatchObject({
      actorKind: 'user',
      actorUserId: owner.id,
      actorAgentId: null,
      resourceType: 'note',
      resourceId: source.id,
    })
    expect(event?.data).toMatchObject({
      reason: 'shortest_ambiguous',
    })
  })

  it('rewrites relative refs inside moved folders when only the source path changes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-source-folder'),
      config: { links: { path: 'relative', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertNote(workspace.id, { name: 'Target' })
    const parent = await insertFolder(workspace.id, { name: 'Parent' })
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: folder.id,
      content: 'See [[../Target]]',
    })
    await reindexNoteRefs(source)
    const prior = new Y.Doc()
    Y.applyUpdate(prior, await loadOrCreateDocState(source.id))
    const cursor = Y.createRelativePositionFromTypeIndex(prior.getText('content'), 2)

    await moveFolderForUser(owner.id, folder.id, parent.id, workspace.id)

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('See [[../../Target]]')
    const next = new Y.Doc()
    Y.applyUpdate(next, await loadOrCreateDocState(source.id))
    expect(next.getText('content').toString()).toBe(updated?.content)
    expect(Y.createAbsolutePositionFromRelativePosition(cursor, next)?.index).toBe(2)
    prior.destroy()
    next.destroy()
  })

  it.each(['move', 'rename'])('recovers an interrupted folder %s after old paths are reused', async action => {
    const owner = await insertUser()
    const { id: workspaceId } = await insertWorkspace(owner.id, { config: { links: { path: 'relative' } } })
    await insertMember(workspaceId, owner.id, 'owner')
    const parent = await insertFolder(workspaceId, { name: 'Parent' })
    const old = await insertFolder(workspaceId, { name: 'Old' })
    const nested = await insertFolder(workspaceId, { name: 'Nested', parentFolderId: old.id })
    const root = await insertNote(workspaceId, { name: 'Root', content: '[[Old/Nested/Plan]] ![[Old/Nested/map.png]]' })
    const plan = await insertNote(workspaceId, { name: 'Plan', parentFolderId: nested.id, content: '[[../../Root]]' })
    const image = await insertFile(workspaceId, { name: 'map.png', parentFolderId: nested.id, path: 'Old/Nested/map.png' })
    await reindexNoteRefs(root)
    await reindexNoteRefs(plan)
    const change = () => action === 'move'
      ? moveFolderForUser(owner.id, old.id, parent.id, workspaceId)
      : renameFolderForUser(owner.id, old.id, 'New', workspaceId)
    const content = async (id: string) => (await db.query.notes.findFirst({ where: eq(notes.id, id) }))?.content
    await db.run(sql`create trigger interrupt_repair before insert on refs begin select raise(abort, 'Interrupted'); end`)
    try {
      await change()
      expect(await content(root.id)).toBe(root.content)
    } finally {
      await db.run(sql`drop trigger interrupt_repair`)
    }
    await change()
    const replacement = await insertFolder(workspaceId, { name: 'Old' })
    const other = await insertFolder(workspaceId, { name: 'Nested', parentFolderId: replacement.id })
    await insertNote(workspaceId, { name: 'Plan', parentFolderId: other.id })
    await insertFile(workspaceId, {
      name: 'map.png', parentFolderId: other.id, path: 'Old/Nested/map.png', storageKey: id('replacement'),
    })
    await insertNote(workspaceId, { name: 'Root', parentFolderId: parent.id })
    await indexing.reindexWorkspaceRefs(workspaceId)
    const targets = async () => (await db.query.refs.findMany({ where: eq(refs.workspaceId, workspaceId) }))
      .map(link => link.targetId).sort()
    expect(await targets()).toEqual([plan.id, image.id, root.id].sort())
    await retryRepair('refs.folder:' + old.id)
    const path = action === 'move' ? 'Parent/Old' : 'New'
    expect(await content(root.id)).toBe(`[[${path}/Nested/Plan]] ![[${path}/Nested/map.png]]`)
    expect(await content(plan.id)).toBe(action === 'move' ? '[[../../../Root]]' : plan.content)
    expect(await targets()).toEqual([plan.id, image.id, root.id].sort())
  })

  it('rolls back path changes when their repair cannot be enqueued', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Old' })
    const file = await insertFile(workspace.id, {
      name: 'cover.png', path: 'Old/cover.png', parentFolderId: folder.id, state: 'reserved', createdByUserId: owner.id,
    })
    await db.run(sql`create trigger reject_repair before insert on jobs when new.queue='refs'
      begin select raise(abort, 'Job unavailable'); end`)
    try {
      await expect(renameFolderForUser(owner.id, folder.id, 'New', workspace.id)).rejects.toThrow()
      await expect(renameFileForUser(owner.id, file.id, 'hero', workspace.id)).rejects.toThrow()
      expect(await db.query.folders.findFirst({ where: eq(folders.id, folder.id) })).toMatchObject({ name: 'Old' })
      expect(await db.query.files.findFirst({ where: eq(files.id, file.id) })).toMatchObject({ path: 'Old/cover.png' })
    } finally {
      await db.run(sql`drop trigger reject_repair`)
    }
  })

  it('notifies once when moving a folder with unchanged links across index batches', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-batch-move'),
      config: { links: { path: 'relative', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Draft' })
    const target = await insertNote(workspace.id, { name: 'Target', parentFolderId: folder.id })
    const sources: string[] = []
    for (let i = 0; i <= indexing.sourceBatchSize; i++) {
      const source = await insertNote(workspace.id, {
        name: 'Source' + i, parentFolderId: folder.id, content: 'See [[Target]]',
      })
      sources.push(source.id)
    }
    await indexing.reindexSources(workspace.id, sources)
    const notifications: string[][] = []
    const stop = subscribeWorkspaceEvents(workspace.id, event => {
      if (event.type === 'refs.invalidate') notifications.push(event.noteIds ?? [])
    })
    try {
      await renameFolderForUser(owner.id, folder.id, 'Final', workspace.id)
    } finally {
      stop()
    }
    const links = await db.query.refs.findMany({ where: eq(refs.workspaceId, workspace.id) })
    expect(links).toHaveLength(sources.length)
    expect(links.every(link => link.targetId === target.id && link.rawHref === 'Target')).toBe(true)
    expect(links.every(link => link.resolvedPath?.startsWith('Final/'))).toBe(true)
    expect(notifications).toHaveLength(1)
    expect(notifications[0].sort()).toEqual(sources.sort())
  })

  it('skips a full directory read for a new name when only unresolved links exist', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-sparse-tree') })
    const source = await insertNote(workspace.id, { name: 'Source', content: '[[Target]]' })
    await reindexNoteRefs(source)
    const change = (name: string) => reconcileTargetRefs({
      actor: userActorRef(owner.id), workspaceId: workspace.id, aliases: [name],
    })
    await insertNote(workspace.id, { name: 'Other' })
    const graph = vi.spyOn(indexing, 'loadWorkspaceRefGraph')
    try {
      await change('Other')
      expect(graph).not.toHaveBeenCalled()
    } finally {
      graph.mockRestore()
    }
    const target = await insertNote(workspace.id, { name: 'Target' })
    await change('Target')
    const link = await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect(link?.targetId).toBe(target.id)
  })

  it('does not rewrite absolute refs when only the source path changes', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-absolute-source-folder'),
      config: { links: { path: 'absolute', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    await insertNote(workspace.id, { name: 'Target' })
    const parent = await insertFolder(workspace.id, { name: 'Parent' })
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: folder.id,
      content: 'See [[Target]]',
    })
    await reindexNoteRefs(source)

    await moveFolderForUser(owner.id, folder.id, parent.id, workspace.id)

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('See [[Target]]')
  })

  it('reindexes refs after link path settings change', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-link-path'),
      config: { links: { path: 'relative', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    const target = await insertNote(workspace.id, { name: 'Target', parentFolderId: folder.id })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: folder.id,
      content: 'See [[Folder/Target]]',
    })
    await reindexNoteRefs(source)

    const indexed = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Folder/Target')),
    })
    expect(indexed).toMatchObject({
      targetType: 'note',
      targetId: target.id,
      resolvedPath: 'Folder/Target',
    })
    await db.insert(refs).values({
      id: id('stale-ref'),
      workspaceId: workspace.id,
      sourceNoteId: source.id,
      targetType: 'unresolved',
      targetId: null,
      rawHref: 'stale.pdf',
      resolvedPath: 'Folder/stale.pdf',
      kind: 'link',
      anchorStart: 0,
      anchorEnd: 9,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    await updateWorkspaceSettingsForUser(owner.id, workspace.id, {
      config: { links: { path: 'absolute' } },
    })

    const repaired = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Folder/Target')),
    })
    expect(repaired).toMatchObject({
      targetType: 'note',
      targetId: target.id,
      resolvedPath: 'Folder/Target',
    })
    const stale = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'stale.pdf')),
    })
    expect(stale).toBeUndefined()
  })

  it('rewrites absolute target refs to absolute paths after target folder moves', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id('refs-absolute-target-folder'),
      config: { links: { path: 'absolute', syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const parent = await insertFolder(workspace.id, { name: 'Parent' })
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    await insertNote(workspace.id, { name: 'Target', parentFolderId: folder.id })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      content: 'See [[Folder/Target]]',
    })
    await reindexNoteRefs(source)

    await moveFolderForUser(owner.id, folder.id, parent.id, workspace.id)

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('See [[Parent/Folder/Target]]')
  })

  it('marks inbound refs unresolved on note delete and resolves them on restore', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-delete-restore') })
    await insertMember(workspace.id, owner.id, 'owner')
    const target = await insertNote(workspace.id, { name: 'Target' })
    const source = await insertNote(workspace.id, { name: 'Source', content: 'See [[Target]]' })
    await reindexNoteRefs(source)

    await deleteNoteForUser(owner.id, target.id, workspace.id)

    const deletedRef = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Target')),
    })
    expect(deletedRef).toMatchObject({
      targetType: 'unresolved',
      targetId: null,
      resolvedPath: 'Target',
    })

    await restoreNoteForUser(owner.id, target.id, workspace.id)

    const restoredRef = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Target')),
    })
    expect(restoredRef).toMatchObject({
      targetType: 'note',
      targetId: target.id,
      resolvedPath: 'Target',
    })
  })

  it('removes outbound refs from trashed folder descendants and reindexes them on restore', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('refs-folder-delete-restore') })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Folder' })
    const target = await insertNote(workspace.id, { name: 'Target' })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: folder.id,
      content: 'See [[Target]]',
    })
    await reindexNoteRefs(source)

    await deleteFolderForUser(owner.id, folder.id, workspace.id)

    const deletedSourceRef = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Target')),
    })
    expect(deletedSourceRef).toBeUndefined()

    await restoreFolderForUser(owner.id, folder.id, workspace.id)

    const restoredSourceRef = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, 'Target')),
    })
    expect(restoredSourceRef).toMatchObject({
      targetType: 'note',
      targetId: target.id,
      resolvedPath: 'Target',
    })
  })

  it.each([
    {
      linkPath: 'absolute' as const,
      initialHref: 'TargetFolder/Target',
      expectedHref: 'TargetFolder/Renamed',
    },
    {
      linkPath: 'relative' as const,
      initialHref: '../TargetFolder/Target',
      expectedHref: '../TargetFolder/Renamed',
    },
    {
      linkPath: 'shortest' as const,
      initialHref: 'Target',
      expectedHref: 'Renamed',
    },
  ])('rewrites note rename refs for $linkPath link mode', async ({ linkPath, initialHref, expectedHref }) => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id(`refs-note-rename-${linkPath}`),
      config: { links: { path: linkPath, syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const sourceFolder = await insertFolder(workspace.id, { name: 'SourceFolder' })
    const targetFolder = await insertFolder(workspace.id, { name: 'TargetFolder' })
    const target = await insertNote(workspace.id, {
      name: 'Target',
      parentFolderId: targetFolder.id,
      content: '# Target',
    })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: sourceFolder.id,
      content: `See [[${initialHref}]]`,
    })
    await reindexNoteRefs(source)

    await updateNoteContentForUser(owner.id, target.id, '# Renamed', workspace.id)

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    const row = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.targetId, target.id)),
    })
    expect(updated?.content).toBe(`See [[${expectedHref}]]`)
    expect(row).toMatchObject({
      targetType: 'note',
      targetId: target.id,
      rawHref: expectedHref,
      resolvedPath: 'TargetFolder/Renamed',
    })
  })

  it.each([
    {
      linkPath: 'absolute' as const,
      initialHref: 'TargetFolder/image.png',
      expectedHref: 'TargetFolder/hero.png',
    },
    {
      linkPath: 'relative' as const,
      initialHref: '../TargetFolder/image.png',
      expectedHref: '../TargetFolder/hero.png',
    },
    {
      linkPath: 'shortest' as const,
      initialHref: 'image.png',
      expectedHref: 'hero.png',
    },
  ])('rewrites file rename refs for $linkPath link mode', async ({ linkPath, initialHref, expectedHref }) => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, {
      handle: id(`refs-file-rename-${linkPath}`),
      config: { links: { path: linkPath, syntax: 'wikilink' } },
    })
    await insertMember(workspace.id, owner.id, 'owner')
    const sourceFolder = await insertFolder(workspace.id, { name: 'SourceFolder' })
    const targetFolder = await insertFolder(workspace.id, { name: 'TargetFolder' })
    const file = await insertFile(workspace.id, {
      name: 'image.png',
      path: 'TargetFolder/image.png',
      parentFolderId: targetFolder.id,
      state: 'reserved',
      createdByUserId: owner.id,
    })
    const source = await insertNote(workspace.id, {
      name: 'Source',
      parentFolderId: sourceFolder.id,
      content: `![[${initialHref}]]`,
    })
    await reindexNoteRefs(source)

    await renameFileForUser(owner.id, file.id, 'hero', workspace.id)

    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    const row = await db.query.refs.findFirst({
      where: and(eq(refs.sourceNoteId, source.id), eq(refs.targetId, file.id)),
    })
    expect(updated?.content).toBe(`![[${expectedHref}]]`)
    expect(row).toMatchObject({
      targetType: 'file',
      targetId: file.id,
      rawHref: expectedHref,
      resolvedPath: 'TargetFolder/hero.png',
    })
  })

  it('rolls back a closed note, Yjs state and history if its rewritten links cannot be indexed', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const source = await insertNote(workspace.id, { name: 'Source', content: '[[Old]]' })
    await reindexNoteRefs(source)
    await loadOrCreateDocState(source.id)
    const read = () => Promise.all([
      db.query.notes.findFirst({ where: eq(notes.id, source.id) }),
      db.query.noteStates.findFirst({ where: eq(noteStates.noteId, source.id) }),
      db.query.noteVersions.findMany({ where: eq(noteVersions.noteId, source.id) }),
      db.query.refs.findMany({ where: eq(refs.sourceNoteId, source.id) }),
    ])
    const before = await read()
    const save = () => applyNoteRewrite(userActorRef(owner.id), source, 'target_moved', [
      { from: 2, to: 5, oldText: 'Old', newText: 'New' },
    ])
    await db.run(sql`create trigger reject_ref_rewrite before insert on refs
      begin select raise(abort, 'Simulated indexing failure'); end`)
    try {
      await expect(save()).rejects.toThrow()
      expect(await read()).toEqual(before)
    } finally {
      await db.run(sql`drop trigger reject_ref_rewrite`)
    }
    await save()
    const [note, state, versions, links] = await read()
    expect(note?.content).toBe('[[New]]')
    expect(state?.ydoc).not.toEqual(before[1]?.ydoc)
    expect(versions).toHaveLength(1)
    expect(links[0]?.rawHref).toBe('New')
  })

  it('repairs available sources immediately and retries an unavailable source by file ID', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const file = await insertFile(workspace.id, { name: 'cover.png', state: 'reserved', createdByUserId: owner.id })
    const unavailable = await insertNote(workspace.id, { name: 'Busy', content: '![Cover](cover.png)' })
    const ready = await insertNote(workspace.id, { name: 'Ready', content: '![[cover.png]]' })
    await reindexNoteRefs(unavailable)
    await reindexNoteRefs(ready)
    const rewrite = vi.spyOn(live, 'applyRefRewriteToActiveCollabDoc').mockImplementation(async ({ noteId }) => {
      if (noteId === unavailable.id) throw new ApiError(503, 'Cannot contact live document')
      return { status: 'inactive' }
    })
    try {
      await renameFileForUser(owner.id, file.id, 'hero', workspace.id)
      expect((await db.query.notes.findFirst({ where: eq(notes.id, unavailable.id) }))?.content).toBe(unavailable.content)
      expect((await db.query.notes.findFirst({ where: eq(notes.id, ready.id) }))?.content).toBe('![[hero.png]]')
      expect(await db.query.events.findFirst({ where: eq(events.resourceId, unavailable.id) })).toBeUndefined()
    } finally {
      rewrite.mockRestore()
    }
    await insertFile(workspace.id, { name: 'cover.png', storageKey: id('replacement'), createdByUserId: owner.id })
    await reindexNoteRefs(unavailable)
    expect(await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, unavailable.id) }))
      .toMatchObject({ targetId: file.id })
    await retryRepair('refs.file:' + file.id)
    expect((await db.query.notes.findFirst({ where: eq(notes.id, unavailable.id) }))?.content).toBe('![Cover](hero.png)')
    expect(await db.query.events.findFirst({ where: eq(events.resourceId, unavailable.id) }))
      .toMatchObject({ type: 'ref.rewritten' })
  })

  it.each(['initially', 'during the rewrite'])('respects a note locked %s when its target moves', async when => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const file = await insertFile(workspace.id, { name: 'cover.png', state: 'reserved', createdByUserId: owner.id })
    const source = await insertNote(workspace.id, { content: '![Cover](cover.png)' })
    await reindexNoteRefs(source)
    const lock = () => db.update(notes).set({ locked: true }).where(eq(notes.id, source.id))
    if (when === 'initially') await lock()
    const rewrite = vi.spyOn(live, 'applyRefRewriteToActiveCollabDoc').mockImplementationOnce(async () => {
      if (when === 'during the rewrite') await lock()
      return { status: 'inactive' }
    })
    try {
      await renameFileForUser(owner.id, file.id, 'hero', workspace.id)
      expect((await db.query.notes.findFirst({ where: eq(notes.id, source.id) }))?.content).toBe(source.content)
      expect(await db.query.events.findFirst({ where: eq(events.resourceId, source.id) }))
        .toMatchObject({ type: 'ref.rewrite_conflict' })
      expect(rewrite).toHaveBeenCalledTimes(when === 'initially' ? 0 : 1)
    } finally {
      rewrite.mockRestore()
    }
  })

  it('records a conflicted rename without overwriting a concurrent save or failing the move', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const file = await insertFile(workspace.id, { name: 'cover.png' })
    const source = await insertNote(workspace.id, { content: '![Cover](cover.png)' })
    await reindexNoteRefs(source)
    const rewrite = vi.spyOn(live, 'applyRefRewriteToActiveCollabDoc').mockImplementationOnce(async () => {
      await db.update(notes).set({ content: '[[New edit]]' }).where(eq(notes.id, source.id))
      return { status: 'inactive' }
    })
    try {
      await db.update(files).set({ name: 'new.png', path: 'new.png' }).where(eq(files.id, file.id))
      await reconcileTargetRefs({
        workspaceId: workspace.id, fileIds: [file.id], actor: userActorRef(owner.id), aliases: ['new.png'],
      })
      expect(rewrite).toHaveBeenCalledWith(expect.objectContaining({ expectedContent: source.content }))
      expect((await db.query.notes.findFirst({ where: eq(notes.id, source.id) }))?.content).toBe('[[New edit]]')
      expect((await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) }))?.rawHref).toBe('New edit')
      expect(await db.query.events.findFirst({ where: eq(events.resourceId, source.id) }))
        .toMatchObject({ type: 'ref.rewrite_conflict' })
    } finally {
      rewrite.mockRestore()
    }
  })

  it('disambiguates encoded shortest references with the same filename in another folder', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id, { config: { links: { path: 'shortest' } } })
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id, { name: 'Media' })
    const original = await insertFile(workspace.id, { name: 'Photo 1.png', path: 'Media/Photo 1.png', parentFolderId: folder.id })
    const source = await insertNote(workspace.id, { content: '[Cover](Photo%201.png)' })
    await reindexNoteRefs(source)
    await insertFile(workspace.id, { name: 'Photo 1.png', path: 'Photo 1.png' })
    await reconcileTargetRefs({ actor: userActorRef(owner.id), workspaceId: workspace.id, aliases: ['Photo 1.png'] })
    const after = await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect(after).toMatchObject({ targetId: original.id, rawHref: 'Media/Photo%201.png' })
  })

  it('moves self-links by identity even when the previous path now selects another note', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const alpha = await insertFolder(workspace.id, { name: 'alpha' })
    const docs = await insertFolder(workspace.id, { name: 'docs' })
    const zeta = await insertFolder(workspace.id, { name: 'zeta' })
    await insertNote(workspace.id, { name: 'A', parentFolderId: alpha.id })
    const source = await insertNote(workspace.id, {
      name: 'A', content: '[[A#intro|Self]] [self](docs/A)', parentFolderId: docs.id,
    })
    await reindexNoteRefs(source)
    await moveNoteForUser(owner.id, source.id, zeta.id, workspace.id)
    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('[[zeta/A#intro|Self]] [self](zeta/A)')
    const rows = await db.query.refs.findMany({ where: eq(refs.sourceNoteId, source.id) })
    expect(rows.map(row => row.targetId)).toEqual([source.id, source.id])
  })

  it('keeps root links when new sibling entries shadow them in absolute mode', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const docs = await insertFolder(workspace.id, { name: 'docs' })
    const guide = await insertNote(workspace.id, { name: 'Guide' })
    const source = await insertNote(workspace.id, {
      name: 'Index', content: '[a](Guide) [[Guide.md#Title|Go]] [[/Guide]]', parentFolderId: docs.id,
    })
    await reindexNoteRefs(source)
    await insertNote(workspace.id, { name: 'Guide', parentFolderId: docs.id })
    await reconcileTargetRefs({ actor: userActorRef(owner.id), workspaceId: workspace.id, aliases: ['Guide', 'Guide.md'] })
    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('[a](/Guide) [[/Guide#Title|Go]] [[/Guide]]')
    await reindexNoteRefs(source)
    const rows = await db.query.refs.findMany({ where: eq(refs.sourceNoteId, source.id) })
    expect(rows.map(row => row.targetId)).toEqual([guide.id, guide.id, guide.id])
  })

  it.each(['rename', 'restore'])('leaves unrelated ambiguous links untouched on folder %s', async action => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id, { config: { links: { path: 'shortest' } } })
    await insertMember(workspace.id, owner.id, 'owner')
    const work = await insertFolder(workspace.id, { name: 'Work' })
    const other = await insertFolder(workspace.id, { name: 'Other' })
    const docs = await insertFolder(workspace.id, { name: 'Docs' })
    const original = await insertNote(workspace.id, { name: 'Plan', parentFolderId: work.id })
    await insertNote(workspace.id, { name: 'Plan', parentFolderId: other.id })
    await insertNote(workspace.id, { name: 'Readme', parentFolderId: docs.id })
    const source = await insertNote(workspace.id, { name: 'Index', parentFolderId: work.id, content: '[[Plan]]' })
    await reindexNoteRefs(source)
    if (action === 'restore') {
      await deleteFolderForUser(owner.id, docs.id, workspace.id)
      await restoreFolderForUser(owner.id, docs.id, workspace.id)
    } else {
      await renameFolderForUser(owner.id, docs.id, 'Archive', workspace.id)
    }
    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe(source.content)
    const link = await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect(link?.targetId).toBe(original.id)
  })

  it('resolves a previously missing relative link when its source folder moves', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const docs = await insertFolder(workspace.id, { name: 'Docs' })
    const other = await insertFolder(workspace.id, { name: 'Other' })
    const target = await insertNote(workspace.id, { name: 'Plan', parentFolderId: other.id })
    const source = await insertNote(workspace.id, { name: 'Index', parentFolderId: docs.id, content: '[[../Plan]]' })
    await reindexNoteRefs(source)
    const link = () => db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect((await link())?.targetType).toBe('unresolved')
    await moveFolderForUser(owner.id, docs.id, other.id, workspace.id)
    expect((await link())?.targetId).toBe(target.id)
  })

  it('protects path links shadowed by a folder move, including other links in a rewritten source', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const docs = await insertFolder(workspace.id, { name: 'docs' })
    const api = await insertFolder(workspace.id, { name: 'api' })
    const other = await insertFolder(workspace.id, { name: 'other' })
    const moved = await insertFolder(workspace.id, { name: 'api', parentFolderId: other.id })
    const original = await insertNote(workspace.id, { name: 'Auth', parentFolderId: api.id })
    await insertNote(workspace.id, { name: 'Auth', parentFolderId: moved.id })
    const source = await insertNote(workspace.id, {
      name: 'Index', parentFolderId: docs.id, content: '[[api/Auth]] [[other/api/Auth]]',
    })
    await reindexNoteRefs(source)
    await moveFolderForUser(owner.id, moved.id, docs.id, workspace.id)
    const updated = await db.query.notes.findFirst({ where: eq(notes.id, source.id) })
    expect(updated?.content).toBe('[[/api/Auth]] [[docs/api/Auth]]')
    const row = await db.query.refs.findFirst({ where: and(eq(refs.sourceNoteId, source.id), eq(refs.rawHref, '/api/Auth')) })
    expect(row?.targetId).toBe(original.id)
  })

  it('recognizes mixed literal and escaped characters in imported shortest links', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id, { config: { links: { path: 'shortest' } } })
    await insertMember(workspace.id, owner.id, 'owner')
    const docs = await insertFolder(workspace.id, { name: 'docs' })
    const original = await insertNote(workspace.id, { name: 'Notes (1)', parentFolderId: docs.id })
    const source = await insertNote(workspace.id, { content: '[n](Notes%20(1))' })
    await reindexNoteRefs(source)
    await insertNote(workspace.id, { name: 'Notes (1)' })
    await reconcileTargetRefs({ actor: userActorRef(owner.id), workspaceId: workspace.id, aliases: ['Notes (1)'] })
    const after = await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect(after).toMatchObject({ targetId: original.id, rawHref: 'docs/Notes%20%281%29' })
  })

  it('retains a self-link when a new heading changes the name of a note', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const note = await insertNote(workspace.id, { name: 'Draft', content: '# Draft\n[[Draft#Intro]]' })
    await reindexNoteRefs(note)
    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# Final\n[[Draft#Intro]] and [[Final]]')
    await flushDocState(note.id, doc, [{
      userId: owner.id, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(),
    }])
    doc.destroy()
    const current = await db.query.notes.findFirst({ where: eq(notes.id, note.id) })
    expect(current?.content).toBe('# Final\n[[Final#Intro]] and [[Final]]')
    const links = await db.query.refs.findMany({ where: eq(refs.sourceNoteId, note.id) })
    expect(links.map(row => row.targetId)).toEqual([note.id, note.id])
  })

  it('fills in earlier backlinks when a new heading gives the target its name', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const folder = await insertFolder(workspace.id)
    const source = await insertNote(workspace.id, { name: 'Source', parentFolderId: folder.id, content: '[[New Note]]' })
    const target = await insertNote(workspace.id, { name: 'Draft', content: '' })
    await reindexNoteRefs(source)
    const doc = new Y.Doc()
    doc.getText('content').insert(0, '# New Note')
    await flushDocState(target.id, doc, [{
      userId: owner.id, firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(),
    }])
    const current = await db.query.notes.findFirst({ where: eq(notes.id, target.id) })
    expect(current?.name).toBe('New Note')
    const inbound = await db.query.refs.findFirst({ where: eq(refs.sourceNoteId, source.id) })
    expect(inbound).toMatchObject({ targetId: target.id, targetType: 'note', resolvedPath: 'New Note' })
  })

  it('treats SQL wildcard characters in renamed folders literally and resolves new paths', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    const renamed = await insertFolder(workspace.id, { name: 'My_Folder' })
    const other = await insertFolder(workspace.id, { name: 'My Folder' })
    const first = await insertNote(workspace.id, { name: 'A', parentFolderId: renamed.id })
    const untouched = await insertNote(workspace.id, { name: 'B', parentFolderId: other.id })
    const future = await insertNote(workspace.id, { name: 'C', parentFolderId: renamed.id })
    const source = await insertNote(workspace.id, { name: 'Source', content: '[[My_Folder/A]] [[My Folder/B]]' })
    const second = await insertNote(workspace.id, { name: 'Second', content: '[[Archive/C]]' })
    await reindexNoteRefs(source)
    await reindexNoteRefs(second)
    await renameFolderForUser(owner.id, renamed.id, 'Archive', workspace.id)
    expect((await db.query.notes.findFirst({ where: eq(notes.id, source.id) }))?.content)
      .toBe('[[Archive/A]] [[My Folder/B]]')
    const rows = await db.query.refs.findMany({ where: eq(refs.workspaceId, workspace.id) })
    expect(new Set(rows.map(row => row.targetId))).toEqual(new Set([first.id, untouched.id, future.id]))
  })

  it('cannot overwrite newer links with a stale source snapshot', async () => {
    const owner = await insertUser()
    const workspace = await insertWorkspace(owner.id)
    const old = await insertNote(workspace.id, { name: 'Source', content: '[[Before]]' })
    const [fresh] = await db.update(notes).set({ content: '[[After]]' }).where(eq(notes.id, old.id)).returning()
    await reindexNoteRefs(fresh)
    await reindexNoteRefs(old)
    const indexed = await db.query.refs.findMany({ where: eq(refs.sourceNoteId, old.id) })
    expect(indexed.map(row => row.rawHref)).toEqual(['After'])
  })
})
