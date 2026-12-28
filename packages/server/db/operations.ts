import { sql, type SQL, type Column } from 'drizzle-orm'
import { db, queryRows } from '@/db'
import { inList } from './lists'
export { like as ilike } from 'drizzle-orm'

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
export const byteLength = (column: Column) => sql<number>`length(cast(${column} as blob))`
export const selectRows = <T extends Record<string, unknown>>(query: SQL) => queryRows<T>(query)
export const run = (tx: Transaction | typeof db, query: SQL) => tx.run(query)
export const patchConfig = (column: Column, patch: object) => sql`json_patch(${column}, ${JSON.stringify(patch)})`

export function noteWorkspace(noteId: string) {
  return sql`(select workspace_id from notes where id = ${noteId})`
}

// Name allocation and link resolution depend on every structural change,
// but content-only edits matter only for the notes actually being read.
export function entryRevision(workspace: string | SQL, sources: readonly string[]) {
  // Separate maxima let SQLite use change_by_structure and change_by_entry.
  return sql`max(
    coalesce((select max(revision) from workspace_changes
      where workspace_id = ${workspace} and (kind <> 'note' or action <> 'edit')), 0),
    coalesce((select max(revision) from workspace_changes
      where workspace_id = ${workspace} and kind = 'note' and ${inList(sql`entry_id`, sources)}), 0)
  )`
}

export async function withLock<T>(name: string, skipped: T, callback: (renew: () => Promise<void>) => Promise<T>): Promise<T> {
  const owner = crypto.randomUUID()
  const acquired = await db.all(sql`
    insert into maintenance_locks(name, owner, expires) values (${name}, ${owner}, unixepoch()+3600)
    on conflict(name) do update set owner=excluded.owner, expires=excluded.expires
    where expires <= unixepoch() returning name
  `)
  if (!acquired.length) return skipped
  // Workers can suspend between I/O operations. Renew at mutation boundaries
  // instead of relying on a timer that may outlive the scheduled invocation.
  let next = Date.now() + 300_000
  async function renew() {
    if (Date.now() < next) return
    const renewed = await db.all(sql`
      update maintenance_locks set expires = unixepoch()+3600
      where name=${name} and owner=${owner} and expires > unixepoch() returning name
    `)
    if (!renewed.length) throw new Error('Maintenance lock expired: ' + name)
    next = Date.now() + 300_000
  }
  try {
    return await callback(renew)
  } finally {
    await db.run(sql`delete from maintenance_locks where name=${name} and owner=${owner}`)
  }
}
