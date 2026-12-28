import type { Transaction } from '@/db/operations'
import type { SQL } from 'drizzle-orm'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient, type InStatement, type InArgs, type TransactionMode } from '@libsql/client/sqlite3'
import { drizzle } from 'drizzle-orm/libsql'
import { assertProductionEnv } from '@/server/env'
import * as appSchema from './app-schema'
import * as authSchema from './auth-schema'

assertProductionEnv()
const url = process.env.DATABASE_URL
if (!url?.startsWith('file:')) throw new Error('Expected a local file: DATABASE_URL')
// Keep a single owner for the local WAL. Back off asynchronously while a
// transaction owns the connection, so the owner can commit on this event loop.
async function waitForWriter<T>(attempt: () => Promise<T>) {
  const deadline = performance.now() + 5000
  for (let delay = 2; ; delay = Math.min(delay * 2, 80)) {
    try {
      return await attempt()
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) ||
        (error.code !== 'SQLITE_BUSY' && error.code !== 'TRANSACTION_ACTIVE') || performance.now() >= deadline) throw error
      await sleep(delay)
    }
  }
}

const client = createClient({ url, concurrency: 1, timeout: 0 })
const execute = client.execute.bind(client)
const begin = client.transaction.bind(client)
client.execute = (stmt: InStatement, args?: InArgs) =>
  waitForWriter(() => typeof stmt === 'string' ? execute(stmt, args) : execute(stmt))
client.transaction = (mode?: TransactionMode) => waitForWriter(() => begin(mode))
export const db = drizzle(client, { schema: { ...authSchema, ...appSchema } })

// libSQL holds the writer lock for the duration of the callback.
export function transactionAt<T>(_basis: SQL, callback: (tx: Transaction) => Promise<T>) {
  return db.transaction(callback)
}

export function transactionWithSnapshot<Row extends { revision: string | number | null }, T>(
  _basis: SQL, read: (tx: Transaction) => Promise<Row | undefined>,
  callback: (tx: Transaction, row: Row | undefined) => Promise<T>,
) {
  return db.transaction(async tx => callback(tx, await read(tx)))
}

export const provider = 'sqlite'
export const closeDatabase = async () => client.close()
export const checkDatabase = () => client.execute('select 1')
export const queryRows = <T extends Record<string, unknown>>(query: SQL) => db.all<T>(query)
