import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { bindings } from '../../apps/worker/src/product/bindings'
import { db } from '@/db'
import { jobs, notes } from '@/db/app-schema'
import { eq, inArray, sql as query } from 'drizzle-orm'
import * as live from '@/server/collab/invalidation'
import { drainJobs } from '@/server/jobs/runner'
import { flushDocState, flushRoomState } from '@/server/collab/state'
import { reserveFileForNote, uploadReservedFile } from '@/server/files/service'
import { applyImport } from '@/server/imports/apply'
import { createQueuedJobRow } from '@/server/jobs/service'
import { canRewrite } from '@/server/collab/access'
import { rewriteStoredSource } from '@/server/refs/rewrite'
import { reindexSources } from '@/server/refs/indexing'
import { userVersionActor } from '@/server/workspace/history'
import { createFolderForUser, moveFolderForUser, permanentlyDeleteFolderForUser, renameFolderForUser } from '@/server/workspace/folder'
import { uploadWorkspaceFilesForUser } from '@/server/uploads/service'
import { recordVisitForUser } from '@/server/workspace/visit'
import { createNoteForUser, duplicateNoteForUser, moveNoteForUser, permanentlyDeleteNoteForUser } from '@/server/workspace/note'
import { createWorkspaceForUser, getOrCreateWorkspaceForUser } from '@/server/workspace/service'
import { id, insertFolder, insertMember, insertNote, insertShare, insertUser, insertWorkspace } from './helpers'
import { setupDbTests } from './permissions-helpers'

describe('Worker transaction concurrency', () => {
  setupDbTests()
  let sql, owner, workspace, note, target
  beforeEach(async () => {
    owner = await insertUser()
    workspace = await insertWorkspace(owner.id)
    await insertMember(workspace.id, owner.id, 'owner')
    note = await insertNote(workspace.id, { name: 'Post', content: '# Post' })
    target = await insertNote(workspace.id, { name: 'Target' })
    sql = new DatabaseSync(new URL(process.env.DATABASE_URL))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    sql.close()
  })

  // Commit a competing writer between D1's reads and its atomic batch.
  function compete(write) {
    let attempts = 0
    const { DIRECTORY } = bindings
    const batch = DIRECTORY.batch.bind(DIRECTORY)
    vi.spyOn(DIRECTORY, 'batch').mockImplementation(statements => {
      write(++attempts)
      return batch(statements)
    })
  }

  async function save(title = 'Post', body = '[[Target]]') {
    const doc = new Y.Doc()
    try {
      doc.getText('content').insert(0, '# ' + title + '\n\n' + body)
      return await flushDocState(note.id, doc, [userVersionActor(owner.id, new Date().toISOString())])
    } finally {
      doc.destroy()
    }
  }

  it.each(['lost reply', 'interrupted callback', 'restart', 'second rename', 'unavailable source'])(
    'keeps a reused title from stealing an inbound link after %s', async failure => {
      const source = await insertNote(workspace.id, { name: 'Ref', content: '# Ref\n[[Post#Intro|read]]' })
      await reindexSources(workspace.id, [source.id])
      const read = () => sql.prepare('select content, target_id from notes n join refs r on n.id=r.source_note_id where n.id=?').get(source.id)
      const pending = []
      const rename = async title => {
        const doc = new Y.Doc()
        try {
          doc.getText('content').insert(0, '# ' + title)
          return await flushRoomState(note.id, doc, [userVersionActor(owner.id, new Date().toISOString())], [], {
            deferRewrite: task => pending.push(task),
          })
        } finally { doc.destroy() }
      }
      const directory = bindings.DIRECTORY
      if (failure === 'lost reply') {
        const batch = directory.batch.bind(directory)
        vi.spyOn(directory, 'batch').mockImplementationOnce(async statements => {
          await batch(statements)
          throw new Error('Reply lost after commit')
        })
        await expect(rename('Renamed')).rejects.toThrow('Reply lost')
        expect(await rename('Renamed')).toMatchObject({ changed: false })
      } else {
        await rename('Renamed')
      }
      if (failure === 'interrupted callback') {
        vi.spyOn(directory, 'prepare').mockImplementationOnce(() => { throw new Error('Read unavailable') })
        await expect(pending.shift()()).rejects.toMatchObject({ cause: { message: 'Read unavailable' } })
      }
      if (failure === 'second rename') await rename('Latest')
      if (failure === 'unavailable source') {
        vi.spyOn(live, 'applyRefRewriteToActiveCollabDoc').mockRejectedValueOnce(new Error('Room unavailable'))
        await pending.shift()()
      }
      await insertNote(workspace.id, { name: 'Post', content: '# Post' })
      await reindexSources(workspace.id, [source.id])
      expect(read()).toMatchObject({ target_id: note.id })
      const jobId = 'refs.rename:' + note.id
      const job = () => sql.prepare('select status, attempts from jobs where id=?').get(jobId)
      expect(job()).toEqual({ status: 'queued', attempts: failure === 'unavailable source' ? 1 : 0 })
      if (failure === 'lost reply' || failure === 'second rename') {
        for (const task of pending) await task()
      } else {
        // A fresh worker has no in-memory callback. Make this retry due first.
        sql.prepare("update jobs set priority=1000, run_at='2000' where id=?").run(jobId)
        await drainJobs(1, false)
      }
      expect(job()).toBeUndefined()
      const title = failure === 'second rename' ? 'Latest' : 'Renamed'
      expect(read()).toEqual({ content: '# Ref\n[[' + title + '#Intro|read]]', target_id: note.id })
    },
  )

  it('recovers a move followed by a title change after a lost commit response', async () => {
    const folder = await insertFolder(workspace.id, { name: 'Dest' })
    await insertNote(workspace.id, { name: 'Post', parentFolderId: folder.id })
    const source = await insertNote(workspace.id, { name: 'Ref', content: '[[Post]]' })
    await reindexSources(workspace.id, [source.id])
    const directory = bindings.DIRECTORY
    const batch = directory.batch.bind(directory)
    vi.spyOn(directory, 'batch').mockImplementationOnce(async statements => {
      await batch(statements)
      throw new Error('Reply lost')
    })
    await expect(moveNoteForUser(owner.id, note.id, folder.id, workspace.id)).rejects.toThrow('Reply lost')
    await insertNote(workspace.id, { name: 'Post' })
    await reindexSources(workspace.id, [source.id])
    await save('Latest', 'body')
    expect(sql.prepare('select target_id from refs where source_note_id=?').get(source.id).target_id).toBe(note.id)
    expect(sql.prepare('select content from notes where id=?').get(source.id).content).toContain('Latest')
    expect(sql.prepare('select id from jobs where id=?').get('refs.rename:' + note.id)).toBeUndefined()
  })

  it('does not apply a closed note rewrite after its agent is revoked', async () => {
    const agentId = id()
    sql.prepare("insert into agents(id,owner_user_id,name,created_at,updated_at) values (?,?,'Editor','now','now')").run(agentId, owner.id)
    const actor = { kind: 'agent', agentId }
    expect(await canRewrite(note.id, actor, new Map())).toBe(true)
    compete(i => i === 1 && sql.prepare("update agents set revoked_at='now' where id=?").run(agentId))
    expect(await rewriteStoredSource({
      actor, noteId: note.id, source: { name: note.name, updatedAt: note.updatedAt }, expectedContent: note.content,
      replacements: [{ from: 2, to: 6, oldText: 'Post', newText: 'Changed' }],
    })).toBe('conflict')
    expect(sql.prepare('select content from notes where id=?').get(note.id).content).toBe('# Post')
    expect(await canRewrite(note.id, actor, new Map())).toBe(false)
  })

  it.each(['locked', 'revoked'])('leaves accurate refs after a rename conflict on a %s source', async reason => {
    const source = await insertNote(workspace.id, { name: 'Ref', content: '[[Post]]', locked: reason === 'locked' })
    await reindexSources(workspace.id, [source.id])
    // The first batch commits the title. Race its inbound rewrite with revocation.
    if (reason === 'revoked') compete(i => i === 2 && sql.prepare('delete from members where workspace_id=? and user_id=?').run(workspace.id, owner.id))
    await save('Renamed', 'body')
    expect(sql.prepare('select content from notes where id=?').get(source.id).content).toBe('[[Post]]')
    expect(sql.prepare('select target_type from refs where source_note_id=?').get(source.id).target_type).toBe('unresolved')
    expect(sql.prepare("select type from events where resource_id=? and type='ref.rewrite_conflict'").get(source.id)).toBeTruthy()
  })

  it.each(['rename', 'move', 'destination', 'new folder', 'new note', 'move note', 'upload'])(
    'aborts %s if a folder grant disappears before commit', async action => {
      const guest = await insertUser()
      const source = await insertFolder(workspace.id, { name: 'Source' })
      const destination = await insertFolder(workspace.id, { name: 'Destination' })
      const child = await insertNote(workspace.id, { parentFolderId: source.id })
      for (const folder of [source, destination]) {
        await insertShare({
          workspaceId: workspace.id, resourceType: 'folder', resourceId: folder.id,
          granteeType: 'user', granteeId: guest.id, createdByUserId: owner.id, accessLevel: 'full_access',
        })
      }
      const revoked = action === 'destination' ? destination : source
      compete(i => i === 1 && sql.prepare('delete from shares where resource_id = ?').run(revoked.id))
      const change = () => {
        switch (action) {
          case 'rename': return renameFolderForUser(guest.id, source.id, 'Renamed', workspace.id)
          case 'new folder': return createFolderForUser(guest.id, source.id, workspace.id)
          case 'new note': return createNoteForUser(guest.id, source.id, workspace.id)
          case 'move note': return moveNoteForUser(guest.id, child.id, destination.id, workspace.id)
          case 'upload': return uploadWorkspaceFilesForUser(guest.id, {
            workspaceId: workspace.id, destinationFolderId: source.id, files: [new File(['Text'], 'New.md')],
          })
          default: return moveFolderForUser(guest.id, source.id, destination.id, workspace.id)
        }
      }
      await expect(change()).rejects.toMatchObject({ status: 404 })
      expect(sql.prepare('select name, parent_folder_id from folders where id=?').get(source.id))
        .toEqual({ name: 'Source', parent_folder_id: null })
      expect(sql.prepare('select id from folders where parent_folder_id=?').all(source.id)).toEqual([])
      expect(sql.prepare('select id from notes where parent_folder_id=?').all(source.id)).toEqual([{ id: child.id }])
    },
  )

  it.each(['rename', 'move'])('reallocates a folder name during %s when a note takes it', async action => {
    const parent = await insertFolder(workspace.id)
    const source = await insertFolder(workspace.id, { name: 'Chosen', parentFolderId: parent.id })
    const destination = action === 'move' ? null : parent.id
    compete(i => i === 1 && sql.prepare('update notes set name=?, parent_folder_id=? where id=?')
      .run('CHOSEN', destination, target.id))
    const folder = action === 'move'
      ? await moveFolderForUser(owner.id, source.id, destination, workspace.id)
      : await renameFolderForUser(owner.id, source.id, 'Chosen', workspace.id)
    expect(folder.name).toBe('Chosen 1')
  })

  it.each(['claim', 'publish'])('rejects a reserved upload after revocation before %s', async phase => {
    const member = await insertUser()
    await insertMember(workspace.id, member.id, 'member')
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image.png')
    const row = await reserveFileForNote(member.id, {
      workspaceId: workspace.id, noteId: note.id, fileName: file.name, size: file.size,
    })
    if (phase === 'claim') {
      compete(i => i === 1 && sql.prepare('delete from members where user_id=?').run(member.id))
    } else {
      // Revoke after the claim commits, while the bytes are in flight.
      sql.exec(`create trigger revoke_on_upload after update of state on files when new.state='uploading'
        begin delete from members where user_id=new.created_by_user_id; end`)
    }
    try {
      await expect(uploadReservedFile(member.id, workspace.id, row.id, file)).rejects.toMatchObject({ status: 404 })
    } finally {
      sql.exec('drop trigger if exists revoke_on_upload')
    }
    expect(sql.prepare('select state from files where id=?').get(row.id).state).toBe(phase === 'claim' ? 'reserved' : 'failed')
  })

  it.each(['notes', 'folders'])('checks admin access again before purging %s', async table => {
    const admin = await insertUser()
    await insertMember(workspace.id, admin.id, 'admin')
    const item = table === 'notes' ? note : await insertFolder(workspace.id)
    sql.prepare(`update ${table} set deleted_at=? where id=?`).run(new Date().toISOString(), item.id)
    compete(i => i === 1 && sql.prepare("update members set role='member' where user_id=?").run(admin.id))
    const purge = table === 'notes' ? permanentlyDeleteNoteForUser : permanentlyDeleteFolderForUser
    await expect(purge(admin.id, item.id, workspace.id)).rejects.toMatchObject({ status: 403 })
    expect(sql.prepare(`select id from ${table} where id=?`).get(item.id)).toBeDefined()
  })

  it('batches interleaved notes by folder while reporting them in input order', async () => {
    const entries = Array.from({ length: 35 }, (_, i) => {
      const parentPath = i % 2 ? 'Odd' : 'Even'
      const name = 'Note' + i
      const path = parentPath + '/' + name + '.md'
      return { name, parentPath, path, normalizedPath: path, content: 'Text ' + i }
    })
    const batches = vi.spyOn(bindings.DIRECTORY, 'batch')
    const { allocation } = await applyImport({
      workspaceId: workspace.id, userId: owner.id, destination: { id: null, path: '' },
      trigger: 'import', rewriteLinks: false, save: async () => {},
    }, { attachments: [], warnings: [], linksRewritten: 0, notes: entries })
    // Each folder takes one creation and two writes capped at 16 notes.
    expect(batches).toHaveBeenCalledTimes(6)
    expect(allocation.notes.map(n => n.sourcePath)).toEqual(entries.map(n => n.path))
    const read = sql.prepare('select name, content, parent_folder_id from notes where id=?')
    for (const [i, item] of allocation.notes.entries()) {
      const parent = allocation.folders.find(f => f.name === entries[i].parentPath)
      expect(read.get(item.id)).toEqual({ name: entries[i].name, content: entries[i].content, parent_folder_id: parent.id })
    }
  })

  it('replans an upload when a folder takes a note name after allocation', async () => {
    const rival = await insertFolder(workspace.id, { name: 'Other' })
    compete(i => i === 1 && sql.prepare('update folders set name=? where id=?').run('Report', rival.id))
    const result = await uploadWorkspaceFilesForUser(owner.id, {
      workspaceId: workspace.id, files: [new File(['# Report'], 'Report.md')],
    })
    expect(sql.prepare('select name from notes where id=?').get(result.created[0].id).name).toBe('Report 1')
  })

  it.each([false, true])('repairs links after a later upload loses its name unless edited (edited=%s)', async edited => {
    const rival = await insertFolder(workspace.id, { name: 'Other' })
    compete(i => {
      if (i !== 2) return
      sql.prepare('update folders set name=? where id=?').run('Report', rival.id)
      if (edited) sql.prepare("update notes set content='Edited' where workspace_id=? and name='A'").run(workspace.id)
    })
    const files = [
      new File(['See [[Report#Details|the plan]]'], 'A.md'),
      ...Array.from({ length: 15 }, (_, i) => new File(['Other'], 'B' + i + '.md')),
      new File(['# Details'], 'Report.md'),
    ]
    const result = await uploadWorkspaceFilesForUser(owner.id, { workspaceId: workspace.id, files })
    if (edited) {
      expect(sql.prepare("select content from notes where workspace_id=? and name='A'").get(workspace.id).content).toBe('Edited')
      expect(result.report.warnings).toContainEqual(expect.objectContaining({ path: 'A.md', code: 'unresolved_link' }))
      return
    }
    const link = sql.prepare(`select s.content, t.name from notes s join refs r on s.id=r.source_note_id
      left join notes t on t.id=r.target_id where s.name='A' and s.workspace_id=?`).get(workspace.id)
    expect(link).toEqual({ content: 'See [[Report 1#Details|the plan]]', name: 'Report 1' })
  })

  it.each(['personal', 'team'])('creates a %s workspace during continuous unrelated saves', async kind => {
    const account = await insertUser()
    const { DIRECTORY } = bindings
    const batch = DIRECTORY.batch.bind(DIRECTORY)
    let saving = false, attempts = 0
    vi.spyOn(DIRECTORY, 'batch').mockImplementation(async statements => {
      if (!saving) {
        saving = true
        try {
          expect(await save('Post ' + ++attempts)).toMatchObject({ changed: true })
        } finally {
          saving = false
        }
      }
      return batch(statements)
    })

    const created = kind === 'personal'
      ? await getOrCreateWorkspaceForUser(account.id)
      : await createWorkspaceForUser(account.id, 'Team', id('team'))
    expect(sql.prepare('select count(*) as n from notes where workspace_id=?').get(created.id).n).toBe(1)
    expect(attempts).toBe(1)
  })

  it('rechecks the account namespace when another user claims the workspace handle', async () => {
    const handle = id('claimed')
    const other = await insertUser()
    compete(i => i === 1 && sql.prepare('update user set handle=? where id=?').run(handle, other.id))
    await expect(createWorkspaceForUser(owner.id, 'Team', handle)).rejects.toMatchObject({
      status: 409, message: 'Handle is already taken',
    })
    expect(sql.prepare('select id from workspaces where handle=?').get(handle)).toBeUndefined()
  })

  it('rechecks a missing row before committing a decision based on its absence', async () => {
    compete(i => i === 1 && sql.prepare('update notes set locked=1 where id=?').run(target.id))
    await db.transaction(async tx => {
      const locked = await tx.query.notes.findFirst({
        where: (n, { and, eq }) => and(eq(n.workspaceId, workspace.id), eq(n.locked, true)),
        columns: { id: true },
      })
      if (!locked) await tx.update(notes).set({ locked: true }).where(eq(notes.id, note.id))
    })
    expect(sql.prepare('select id from notes where locked=1 and workspace_id=?').all(workspace.id))
      .toEqual([{ id: target.id }])
  })

  it('detects changes among otherwise identical rows even when the result count stays the same', async () => {
    compete(i => i === 1 && sql.prepare('update notes set locked=1 where id=?').run(target.id))
    const snapshot = await db.transaction(async tx => {
      const rows = await tx.select({ parent: notes.parentFolderId, locked: notes.locked })
        .from(notes).where(eq(notes.workspaceId, workspace.id)).orderBy(notes.name)
      await tx.update(notes).set({ locked: rows.some(row => row.locked) }).where(eq(notes.id, note.id))
      return rows
    })
    expect(snapshot).toEqual([{ parent: null, locked: false }, { parent: null, locked: true }])
    expect(sql.prepare('select locked from notes where id=?').get(note.id).locked).toBe(1)
  })

  it('checks binary rows even when the read uses all 100 D1 parameters', async () => {
    const ids = [note.id, target.id, ...Array.from({ length: 98 }, () => id('absent'))]
    compete(i => i === 1 && sql.prepare("update notes set content='changed' where id=?").run(target.id))
    let attempts = 0
    await db.transaction(async tx => {
      attempts++
      const rows = await tx.all(query`select '?' as literal, cast(content as blob) from notes
        where ${inArray(notes.id, ids)} order by id`)
      expect(rows).toHaveLength(2)
      await tx.update(notes).set({ locked: true }).where(eq(notes.id, note.id))
    })
    expect(attempts).toBe(2)
  })

  it('discards a pending index replacement if another worker claims the job', async () => {
    const job = {
      ...createQueuedJobRow({ queue: 'cleanup', type: 'reindex', payload: {} }),
      status: 'running', lockedBy: 'first', lockedUntil: new Date(Date.now() + 60000).toISOString(),
    }
    await db.insert(jobs).values(job)
    try {
      sql.prepare("update notes set content='[[Target]]' where id=?").run(note.id)
      compete(i => i === 1 && sql.prepare("update jobs set locked_by='second' where id=?").run(job.id))
      await expect(reindexSources(workspace.id, [note.id], job)).rejects.toThrow('Job lease lost')
      expect(sql.prepare('select * from refs where source_note_id=?').all(note.id)).toEqual([])
    } finally {
      await db.delete(jobs).where(eq(jobs.id, job.id))
    }
  })

  it('rejects a first sign-in if the account is suspended before commit', async () => {
    const account = await insertUser()
    compete(i => i === 1 && sql.prepare('update user set suspended_at=1 where id=?').run(account.id))
    await expect(getOrCreateWorkspaceForUser(account.id)).rejects.toMatchObject({ status: 403 })
    expect(sql.prepare('select id from workspaces where created_by_user_id=?').get(account.id)).toBeUndefined()
  })

  it('rolls back the whole sign-in setup if the initial note fails', async () => {
    const account = await insertUser()
    sql.exec("create trigger fail_initial_note before insert on notes begin select raise(abort, 'note failed'); end")
    try {
      await expect(getOrCreateWorkspaceForUser(account.id)).rejects.toThrow('note failed')
      expect(sql.prepare('select id from workspaces where created_by_user_id=?').get(account.id)).toBeUndefined()
      expect(sql.prepare('select handle, default_workspace_id from user where id=?').get(account.id))
        .toMatchObject({ handle: null, default_workspace_id: null })
    } finally {
      sql.exec('drop trigger fail_initial_note')
    }
  })

  it('rolls back a duplicate with its outline if the initial version fails', async () => {
    sql.exec("create trigger fail_version before insert on note_versions begin select raise(abort, 'version failed'); end")
    try {
      await expect(duplicateNoteForUser(owner.id, note.id, workspace.id)).rejects.toThrow('version failed')
      expect(sql.prepare('select count(*) n from notes where workspace_id=?').get(workspace.id).n).toBe(2)
    } finally {
      sql.exec('drop trigger fail_version')
    }
  })

  it.each(['another workspace', 'unrelated note', 'same note', 'direct write'])(
    'retries only if the read changes during a competing write to %s', async mode => {
      const unrelated = await insertWorkspace(owner.id)
      const scoped = mode === 'another workspace' ? unrelated : workspace
      const local = await insertNote(scoped.id, { name: 'Local' })
      const dependent = mode === 'same note' || mode === 'direct write'
      let attempts = 0
      const change = async tx => {
        attempts++
        const before = await tx.query.notes.findFirst({ where: eq(notes.id, dependent ? note.id : local.id) })
        if (attempts === 1) {
          if (mode === 'direct write') await db.update(notes).set({ content: 'New' }).where(eq(notes.id, note.id))
          else await save()
        }
        await tx.update(notes).set({ content: 'Local' }).where(eq(notes.id, local.id))
        return before.content
      }
      const result = await db.transaction(change)
      expect(attempts).toBe(dependent ? 2 : 1)
      if (dependent) expect(result).toBe(mode === 'direct write' ? 'New' : '# Post\n\n[[Target]]')
    },
  )

  it('saves and indexes links during sustained activity in another workspace', async () => {
    const other = await insertUser()
    const space = await insertWorkspace(other.id)
    const unrelated = await insertNote(space.id)
    compete(i => sql.prepare('update notes set content = ? where id = ?').run('edit ' + i, unrelated.id))
    expect(await save()).toMatchObject({ changed: true })
    expect(sql.prepare('select target_id from refs where source_note_id = ?').get(note.id)).toMatchObject({ target_id: target.id })
  })

  it('ignores unrelated body edits in the same workspace', async () => {
    compete(i => sql.prepare('update notes set content = ? where id = ?').run('typing ' + i, target.id))
    expect(await save()).toMatchObject({ changed: true })
    expect(sql.prepare('select target_id from refs where source_note_id = ?').get(note.id).target_id).toBe(target.id)
  })

  it('does not retry plain saves for unrelated structural changes or snapshot every edit', async () => {
    await save('Post', 'first')
    let attempts = 0
    compete(i => {
      attempts++
      sql.prepare('update notes set name=? where id=?').run('Rename ' + i, target.id)
    })
    expect(await save('Post', 'second')).toMatchObject({ changed: true })
    expect(attempts).toBe(1)
    expect(sql.prepare('select content from note_versions where note_id=?').all(note.id))
      .toEqual([{ content: '# Post\n\nfirst' }])
    expect(sql.prepare('select content from notes where id=?').get(note.id).content).toBe('# Post\n\nsecond')
  })

  it('rejects a visit if the member loses access before commit', async () => {
    const viewer = await insertUser()
    await insertMember(workspace.id, viewer.id, 'member')
    compete(i => i === 1 && sql.prepare('delete from members where user_id=?').run(viewer.id))
    await expect(recordVisitForUser(viewer.id, workspace.id, 'note', note.id)).rejects.toMatchObject({ status: 404 })
    expect(sql.prepare('select id from visits where user_id=?').all(viewer.id)).toEqual([])
  })

  it('rolls back the document and its history if the new link index cannot commit', async () => {
    sql.exec("create trigger fail_index before insert on refs begin select raise(abort, 'index failed'); end")
    try {
      await expect(save()).rejects.toThrow('index failed')
      expect(sql.prepare('select content from notes where id = ?').get(note.id).content).toBe('# Post')
      expect(sql.prepare('select count(*) as n from note_versions where note_id=?').get(note.id).n).toBe(0)
    } finally {
      sql.exec('drop trigger fail_index')
    }
    expect(await save()).toMatchObject({ changed: true })
  })

  it('never commits over a concurrent lock', async () => {
    compete(i => i === 1 && sql.prepare('update notes set locked=1 where id=?').run(note.id))
    expect(await save()).toMatchObject({ rejected: true })
    expect(sql.prepare('select content from notes where id=?').get(note.id).content).toBe('# Post')
  })

  it('recomputes a derived title when a sibling takes it before commit', async () => {
    compete(i => i === 1 && sql.prepare("update notes set name='Claimed' where id=?").run(target.id))
    expect(await save('Claimed')).toMatchObject({ changed: true })
    expect(sql.prepare('select name from notes where id=?').get(note.id).name).toMatch(/^Claimed .+/)
  })
})
