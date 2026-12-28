// Run the same service tests through the production D1 adapter. SQLite
// executes the statements. The adapter still owns conflict checks, read
// ordering and all restrictions on staged writes.
import { vi } from 'vitest'

vi.mock('../../apps/worker/src/product/bindings', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { fileURLToPath } = await import('node:url')
  const path = fileURLToPath(process.env.DATABASE_URL)
  if (!path.endsWith('_test')) throw new Error('Expected a test database')
  const db = new DatabaseSync(path)
  function prepare(sql, params = []) {
    if (params.length > 100) throw new Error('Too many bound parameters in D1 statement')
    const statement = db.prepare(sql)
    return {
      bind: (...values) => prepare(sql, values.map(value => Array.isArray(value) ? Buffer.from(value) : value)),
      first: column => statement.get(...params)?.[column],
      run: () => ({ results: statement.all(...params) }),
      all: () => ({ results: statement.all(...params) }),
      raw() {
        statement.setReturnArrays(true)
        return statement.all(...params).map(row => row.map(value => ArrayBuffer.isView(value) ? Array.from(value) : value))
      },
    }
  }
  function batch(statements) {
    db.exec('begin immediate')
    try {
      const results = statements.map(statement => statement.all())
      db.exec('commit')
      return results
    } catch (error) {
      db.exec('rollback')
      throw error
    }
  }
  return { bindings: { DIRECTORY: { prepare, batch } }, close: () => db.close() }
})

vi.mock('@/db', async () => {
  const directory = await import('../../apps/worker/src/product/database')
  const { close } = await import('../../apps/worker/src/product/bindings')
  return { ...directory, closeDatabase: close }
})
