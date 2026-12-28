import { getTableColumns, sql, type Column, type SQL } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

// D1 allows 100 bound parameters per statement. Keep all chunks inside the caller's transaction.
export function* insertBatches<T>(table: SQLiteTable, rows: readonly T[]) {
  const size = Math.floor(100 / Object.keys(getTableColumns(table)).length)
  if (size < 1) throw new Error('Row exceeds the D1 parameter limit')
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size)
}

// Use one binding for variable-sized lists, including empty lists. The same
// predicate works for reads and staged writes with other parameters.
export function inList(column: Column | SQL, values: readonly string[]) {
  return sql`${column} in (select value from json_each(${JSON.stringify(values)}))`
}
