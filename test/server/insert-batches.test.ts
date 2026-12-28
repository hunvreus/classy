import { getTableColumns } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { expect, it } from 'vitest'
import { noteEditBuffers, noteVersionActors, refs } from '@/db/app-schema'
import { insertBatches } from '@/db/lists'

for (const table of [noteEditBuffers, noteVersionActors, refs] as SQLiteTable[]) {
  const columns = Object.keys(getTableColumns(table))
  it(`keeps ${columns.length}-column inserts within D1's parameter limit`, () => {
    const db = drizzle(async () => ({ rows: [] }))
    const rows = Array.from({ length: 25 }, (_, i) => Object.fromEntries(columns.map(key => [key, String(i)])))
    const batches = Array.from(insertBatches(table, rows))
    expect(batches.flat()).toEqual(rows)
    for (const batch of batches) {
      const { params } = db.insert(table).values(batch).toSQL()
      expect(params).toHaveLength(batch.length * columns.length)
      expect(params.length).toBeLessThanOrEqual(100)
    }
  })
}
