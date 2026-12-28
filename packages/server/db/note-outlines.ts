import { headingLimit } from '@classy/contracts/link-target'
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { db, transactionAt } from '@/db'
import { noteOutlines, notes } from '@/db/app-schema'
import { inList } from '@/db/lists'
import { entryRevision, selectRows, type Transaction } from '@/db/operations'
import { documentHeadings, type Heading } from '@/lib/editor/headings'

function outline({ id, content }: Pick<typeof notes.$inferSelect, 'id' | 'content'>) {
  // SQLite lower() only folds ASCII. Match the editor for non-English headings.
  const headings = documentHeadings(content).map(h => ({ ...h, normalized: h.text.toLowerCase() }))
  return { noteId: id, headings }
}

export async function insertNote(tx: Transaction, note: typeof notes.$inferInsert) {
  await tx.insert(notes).values(note)
  await tx.insert(noteOutlines).values(outline(note))
}

export function updateOutline(tx: Transaction, note: Pick<typeof notes.$inferSelect, 'id' | 'content'>) {
  const row = outline(note)
  return tx.insert(noteOutlines).values(row).onConflictDoUpdate({
    target: noteOutlines.noteId, set: { headings: row.headings },
    setWhere: sql`${noteOutlines.headings} is not excluded.headings`,
  })
}

// Existing directories have no derived outlines until their first search.
// Re-read in bounded transactions so backfill cannot replace a concurrent edit.
async function fillMissingOutlines(workspaceId: string, scope: SQL) {
  const missing = await db.select({ id: notes.id }).from(notes)
    .leftJoin(noteOutlines, eq(noteOutlines.noteId, notes.id))
    .where(and(scope, isNull(noteOutlines.noteId)))
  for (let i = 0; i < missing.length; i += 32) {
    const ids = missing.slice(i, i + 32).map(row => row.id)
    await transactionAt(sql`select ${entryRevision(workspaceId, ids)} as revision`, async tx => {
      const rows = await tx.select({ id: notes.id, content: notes.content }).from(notes)
        .where(and(scope, inList(notes.id, ids)))
      if (rows.length) await tx.insert(noteOutlines).values(rows.map(outline)).onConflictDoNothing()
    })
  }
}

export async function searchOutlines(workspaceId: string, scope: SQL, term: string) {
  await fillMissingOutlines(workspaceId, scope)
  const label = sql`h.value ->> 'normalized'`
  const slug = sql`h.value ->> 'slug'`
  const rows = await selectRows<{ id: string } & Heading>(sql`
    select ${notes.id} as id, h.value ->> 'text' as text, ${slug} as slug,
      h.value ->> 'level' as level, h.value ->> 'line' as line
    from ${notes} join ${noteOutlines} on ${noteOutlines.noteId} = ${notes.id},
      json_each(${noteOutlines.headings}) as h
    where ${scope} and (instr(${label}, ${term}) or instr(${slug}, ${term}))
    order by case
      when ${label} = ${term} or ${slug} = ${term} then 0
      when instr(${label}, ${term}) = 1 or instr(${slug}, ${term}) = 1 then 1
      else 2 end, ${notes.updatedAt} desc, ${notes.id}, h.key
    limit ${headingLimit}
  `)
  return rows.map(({ id, ...heading }) => ({ id, heading }))
}
