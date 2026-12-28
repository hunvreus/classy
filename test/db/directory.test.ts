import { DatabaseSync } from 'node:sqlite'
import { eq, sql } from 'drizzle-orm'
import { expect, it, vi } from 'vitest'
import { db } from '@/db'
import { jobs, notes } from '@/db/app-schema'
import { run, selectRows, withLock } from '@/db/operations'
import { searchNotes } from '@/db/search'
import { leasedWrite,renewLease,claimJob, completeJob, createQueuedJobRow, failJob } from '@/server/jobs/service'
import { deleteRows, insertFile, insertFolder, insertNote, insertUser, insertWorkspace } from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

describeDb('directory adapters', () => {
  setupDbTests()

  it('accepts another writer while a transaction is still open', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    try {
      const note = await insertNote(workspace.id)
      await Promise.all([
        db.transaction(async tx => {
          await tx.update(notes).set({ locked: true }).where(eq(notes.id, note.id))
          await new Promise(resolve => setTimeout(resolve, 20))
        }),
        db.update(notes).set({ name: 'Concurrent' }).where(eq(notes.id, note.id)),
      ])
      expect(await db.query.notes.findFirst({ where: eq(notes.id, note.id) }))
        .toMatchObject({ locked: true, name: 'Concurrent' })
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [workspace.id] })
    }
  })

  it('claims once and fences stale completion and failure after recovery', async () => {
    const job = createQueuedJobRow({ queue: 'cleanup', type: 'example', payload: { count: 3 } })
    await db.insert(jobs).values(job)
    try {
      const expired = await claimJob({ workerId: 'first', queues: ['cleanup'], lockMs: -1 })
      expect(expired?.payload).toEqual(job.payload)
      const results = await Promise.all(['second', 'third'].map(workerId => claimJob({ workerId, queues: ['cleanup'] })))
      const claimed = results.filter(row => row !== null)
      expect(claimed).toHaveLength(1)
      const write=vi.fn()
      await expect(leasedWrite(expired!,write)).rejects.toThrow('Job lease lost')
      expect(write).not.toHaveBeenCalled()
      expect(await renewLease(expired!)).toBe(false)
      const controller=new AbortController()
      controller.abort()
      await expect(leasedWrite({...claimed[0],signal:controller.signal},write)).rejects.toMatchObject({name:'AbortError'})
      await leasedWrite(claimed[0],write)
      expect(write).toHaveBeenCalledOnce()
      await completeJob(expired!)
      await failJob(expired!, new Error('late'))
      const read = () => db.query.jobs.findFirst({ where: eq(jobs.id, job.id) })
      expect(await read()).toMatchObject({ status: 'running', attempts: 2 })
      await completeJob(claimed[0])
      expect(await read()).toMatchObject({ status: 'done' })
    } finally {
      await db.delete(jobs).where(eq(jobs.id, job.id))
    }
  })

  it('orders directory changes even at identical timestamps and purges old names', async () => {
    const user = await insertUser()
    const workspace = await insertWorkspace(user.id)
    const history = () => selectRows<{ revision: number, entry_id: string, action: string, name: string | null }>(sql`
      select revision, entry_id, action, name from workspace_changes
      where workspace_id=${workspace.id} order by revision
    `)
    try {
      const committed = () => {
        const reader = new DatabaseSync(new URL(process.env.DATABASE_URL!), { readOnly: true })
        try {
          return reader.prepare('select count(*) as n from workspace_changes where workspace_id=?').get(workspace.id)?.n
        } finally {
          reader.close()
        }
      }
      const folder = await insertFolder(workspace.id)
      const head = async () => (await selectRows<{ revision: number }>(sql`
        select revision from drive_folder_heads where folder_id=${folder.id}
      `))[0]?.revision
      await insertFile(workspace.id, { parentFolderId: folder.id })
      const note = await insertNote(workspace.id)
      expect(await head()).toBe(2)
      await db.update(notes).set({ content: 'edited' }).where(eq(notes.id, note.id))
      await db.update(notes).set({ content: 'edited' }).where(eq(notes.id, note.id))
      await db.update(notes).set({ parentFolderId: folder.id }).where(eq(notes.id, note.id))
      await db.update(notes).set({ deletedAt: note.updatedAt }).where(eq(notes.id, note.id))
      await db.update(notes).set({ deletedAt: null }).where(eq(notes.id, note.id))
      expect(committed()).toBe(7)
      await expect(db.transaction(async tx => {
        await tx.update(notes).set({ content: 'discard' }).where(eq(notes.id, note.id))
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      expect(committed()).toBe(7)
      expect(await head()).toBe(7)
      const changes = await history()
      expect(changes.map(row => row.action)).toEqual(['create', 'create', 'create', 'edit', 'move', 'trash', 'restore'])
      await db.delete(notes).where(eq(notes.id, note.id))
      expect(await head()).toBe(8)
      expect((await history()).filter(row => row.entry_id === note.id)).toEqual([
        { entry_id: note.id, action: 'purge', revision: 8, name: null },
      ])
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [workspace.id] })
    }
    expect(await history()).toEqual([])
  })

  it('renews the current lease and stops after another owner takes over', async () => {
    const name = crypto.randomUUID()
    const clock = vi.spyOn(Date, 'now')
    try {
      const start = Date.now()
      await expect(withLock(name, false, async renew => {
        expect(await withLock(name, false, async () => true)).toBe(false)
        await run(db, sql`update maintenance_locks set expires=unixepoch()+60 where name=${name}`)
        clock.mockReturnValue(start + 310_000)
        await renew()
        const [row] = await selectRows<{ remaining: number }>(sql`
          select expires-unixepoch() as remaining from maintenance_locks where name=${name}
        `)
        expect(row.remaining).toBeGreaterThan(3500)
        await run(db, sql`update maintenance_locks set owner='successor' where name=${name}`)
        clock.mockReturnValue(start + 620_000)
        await renew()
        return true
      })).rejects.toThrow('Maintenance lock expired')
      expect(await withLock(name, false, async () => true)).toBe(false)
    } finally {
      clock.mockRestore()
      await run(db, sql`delete from maintenance_locks where name=${name}`)
    }
  })

  it('ranks repeated matches and handles Unicode queries and literal FTS operators', async () => {
    const user = await insertUser()
    const space = await insertWorkspace(user.id)
    try {
      const { content: _firstBody, ...first } = await insertNote(space.id, { name: 'Café', content: 'café café 東京' })
      const { content: _secondBody, ...second } = await insertNote(space.id, { name: 'Other', content: 'café tea 東京' })
      expect(await searchNotes(space.id, 'CAFE', 1)).toEqual([first])
      expect(await searchNotes(space.id, '東京 tea', 10)).toEqual([second])
      expect(await searchNotes(space.id, 'the', 10)).toEqual([second])
      expect(await searchNotes(space.id, '東京 OR tea', 10)).toEqual([])
      expect(await searchNotes(space.id, '*"()', 10)).toEqual([])
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [space.id] })
    }
  })

  it('maintains search across edits and limits results to active workspace notes', async () => {
    const user = await insertUser()
    const a = await insertWorkspace(user.id)
    const b = await insertWorkspace(user.id)
    try {
      const { content: _body, ...note } = await insertNote(a.id, { content: 'unicorn', locked: true })
      await insertNote(b.id, { content: 'unicorn' })
      expect(await searchNotes(a.id, 'unicorn', 10)).toEqual([note])
      await db.update(notes).set({ content: 'narwhal' }).where(eq(notes.id, note.id))
      expect(await searchNotes(a.id, 'unicorn', 10)).toEqual([])
      expect(await searchNotes(a.id, 'narwhal', 10)).toHaveLength(1)
      await db.update(notes).set({ deletedAt: new Date().toISOString() }).where(eq(notes.id, note.id))
      expect(await searchNotes(a.id, 'narwhal', 10)).toEqual([])
    } finally {
      await deleteRows({ userIds: [user.id], workspaceIds: [a.id, b.id] })
    }
  })
})
