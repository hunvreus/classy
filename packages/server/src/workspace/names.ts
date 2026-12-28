import { and, eq, isNull, ne, not, or, sql } from 'drizzle-orm'
import type { db } from '@/db'
import { files, folders, notes } from '@/db/app-schema'
import { sanitizeEntryName, truncateEntryName } from '@/lib/workspace/names'

type Reader = Pick<typeof db, 'select'>
type Table = typeof notes | typeof folders | typeof files
type Siblings = { workspaceId: string; parentFolderId: string | null }

// Keep this expression identical to the active sibling indexes.
export function siblingParent(table: Table) {
  return sql`case when ${table.parentFolderId} is null then '' else ${table.parentFolderId} end`
}

export function activeSiblings(table: Table, parent: Siblings) {
  return and(eq(table.workspaceId, parent.workspaceId), isNull(table.deletedAt),
    eq(siblingParent(table), parent.parentFolderId ?? ''))
}

// Bulk planning needs all names. Page large results so a transaction recheck
// never packs an entire directory into a single bound string.
export async function siblingNames(reader: Reader, table: Table, parent: Siblings, excludeId?: string) {
  const result: string[] = []
  const size = 2048
  const key = sql`lower(${table.name})`
  for (;;) {
    const last = result.at(-1)
    const rows = await reader.select({ name: table.name }).from(table)
      .where(and(
        activeSiblings(table, parent),
        excludeId ? ne(table.id, excludeId) : undefined,
        last === undefined ? undefined : sql`${key} > lower(${last})`,
      ))
      .orderBy(key).limit(size)
    for (const row of rows) result.push(row.name)
    if (rows.length < size) return result
  }
}

const ascii = /^[ -~]+$/

// The same indexed lookup protects one proposed name or a batch from an import.
function taken(parent: Siblings, tables: Table[], current?: Table, excludeId?: string) {
  return or(...tables.map(table => sql`exists (
    select 1 from ${table} where ${activeSiblings(table, parent)} and lower(${table.name}) = lower(c.value)
    ${table === current && excludeId ? sql`and ${table.id} <> ${excludeId}` : sql``}
  )`))!
}

export async function entryNamesTaken(reader: Reader, parent: Siblings, names: string[]) {
  const tables = [notes, folders]
  if (!names.every(name => ascii.test(name))) {
    const requested = new Set(names.map(name => name.toLocaleLowerCase()))
    for (const table of tables) {
      const existing = await siblingNames(reader, table, parent)
      if (existing.some(name => requested.has(name.toLocaleLowerCase()))) return true
    }
    return false
  }
  const [match] = await reader.select({ name: sql<string>`c.value` })
    .from(sql`json_each(${JSON.stringify(names)}) c`).where(taken(parent, tables)).limit(1)
  return !!match
}

export async function availableName(
  reader: Reader, parent: Siblings, kind: 'note' | 'folder' | 'file',
  candidate: (index: number) => string, excludeId?: string,
) {
  const tables = kind === 'file' ? [files] : [notes, folders]
  const current = { note: notes, folder: folders, file: files }[kind]
  // SQLite folds ASCII only. Preserve the application's Unicode name rules.
  if (!ascii.test(candidate(0))) {
    const fold = (name: string) => kind === 'file' ? name.toLowerCase() : name.toLocaleLowerCase()
    const used = new Set<string>()
    for (const table of tables) {
      const names = await siblingNames(reader, table, parent, table === current ? excludeId : undefined)
      for (const name of names) used.add(fold(name))
    }
    for (let index = 0; ; index++) {
      const name = candidate(index)
      if (!used.has(fold(name))) return name
    }
  }

  // D1 replays the decision inside the write batch. Returning just the first
  // free candidate also protects against another writer filling a suffix gap.
  const free = not(taken(parent, tables, current, excludeId))
  for (let start = 0, size = 8; ; start += size, size = Math.min(size * 4, 512)) {
    const names = Array.from({ length: size }, (_, i) => candidate(start + i))
    const [match] = await reader.select({ name: sql<string>`c.value` })
      .from(sql`json_each(${JSON.stringify(names)}) c`).where(free).orderBy(sql`c.key`).limit(1)
    if (match) return match.name
  }
}

export function availableEntryName(
  reader: Reader, parent: Siblings, kind: 'note' | 'folder', requested: string, excludeId?: string,
) {
  const fallback = kind === 'note' ? 'Untitled' : 'Untitled Folder'
  const base = sanitizeEntryName(requested, fallback)
  return availableName(reader, parent, kind, i => i ? truncateEntryName(base, ' ' + i, fallback) : base, excludeId)
}
