import { and, desc, eq, getTableColumns, isNull, sql } from 'drizzle-orm'
import { db } from '@/db'
import { notes } from '@/db/app-schema'

const { content: _content, ...metadata } = getTableColumns(notes)

export async function searchNotes(workspaceId: string, query: string, limit: number) {
  const terms = query.match(/[\p{L}\p{N}]+/gu)
  if (!terms) return []
  const expression = terms.map(term => `"${term}"`).join(' AND ')
  const active = and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt))
  const hits = await db.select(metadata).from(notes)
    .innerJoin(sql`note_search`, sql`note_search.rowid = ${notes}.rowid`)
    .where(and(active, sql`note_search match ${expression}`))
    .orderBy(sql`rank`, desc(notes.updatedAt)).limit(limit)
  if (hits.length) return hits

  return db.select(metadata).from(notes)
    .where(and(active, sql`instr(lower(${notes.name}), lower(${query})) > 0`))
    .orderBy(desc(notes.updatedAt)).limit(limit)
}
