import { sql } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { db, queryRows } from '../../apps/worker/src/product/database'

const batch = vi.hoisted(() => vi.fn())
vi.mock('../../apps/worker/src/product/bindings', () => ({
  bindings: {
    DIRECTORY: {
      prepare: query => ({
        first: async () => 1,
        bind: (...values) => ({ query, values, raw: async () => [] }),
      }),
      batch,
    },
  },
}))

beforeEach(() => batch.mockClear())

it('stages recursive folder path updates with named columns in one D1 batch', async () => {
  await db.transaction(async tx => {
    await tx.run(sql`with recursive folder_tree(id) as (select 1) update folders set deleted_at = null where id in (select id from folder_tree)`)
    await tx.run(sql`with recursive ancestors(parent_id, path) as (select 1, 'x'), paths(id, path) as (select * from ancestors)
      update files set path = (select path from paths where paths.id = files.parent_folder_id)`)
  })
  expect(batch).toHaveBeenCalledOnce()
  expect(batch.mock.calls[0][0]).toHaveLength(2)
})

it('guards against reading a staged recursive write inside a transaction', async () => {
  await expect(db.transaction(async tx => {
    await tx.run(sql`with recursive ancestors(id) as (select 1) delete from files where id in (select id from ancestors)`)
    await tx.all(sql`select id from files`)
  })).rejects.toMatchObject({ cause: new Error('D1 cannot read staged changes to files') })
  expect(batch).not.toHaveBeenCalled()
})

it('executes CTE reads with the normal positional result path without submitting a batch', async () => {
  const query = sql`with names(id, name) as (select id, ') update files' from notes),
    refs(id) as (select id from names) select names.id, refs.id from names join refs on names.id = refs.id`
  expect(await db.all(query)).toEqual([])
  expect(await db.transaction(tx => tx.all(query))).toEqual([])
  expect(batch).not.toHaveBeenCalled()
})

it('checks CTE reads for dependencies on staged writes', async () => {
  await expect(db.transaction(async tx => {
    await tx.run(sql`update notes set locked = 1`)
    await tx.all(sql`with active as (select id from notes) select id from active`)
  })).rejects.toMatchObject({ cause: new Error('D1 cannot read staged changes to notes') })
  expect(batch).not.toHaveBeenCalled()
})

it('stages CTE inserts that select rows and rejects them through the read-only API', async () => {
  const query = sql`with refs(id) as (select id from notes) insert into files(id) select id from refs`
  await expect(queryRows(query)).rejects.toThrow('Expected directory read')
  await db.transaction(tx => tx.run(query))
  expect(batch).toHaveBeenCalledOnce()
  expect(batch.mock.calls[0][0]).toHaveLength(1)
})
