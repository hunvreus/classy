import { sql } from 'drizzle-orm'
import type { PublicNotePageData } from '@classy/contracts/navigation'
import { selectRows } from '@/db/operations'
import { renderMarkdownHtml } from '@/server/export-html'

// Read the grant, active ancestry and body from one snapshot. UNION also
// terminates malformed cycles, which cannot reach a workspace root.
export async function getPublicNotePage(handle: string, id: string): Promise<PublicNotePageData | null> {
  const [row] = await selectRows<{ title: string, content: string, level: PublicNotePageData['accessLevel'] }>(sql`
    with recursive target as (
      select n.id, n.workspace_id, n.name, n.content, n.parent_folder_id
      from notes n join workspaces w on w.id = n.workspace_id
      where n.id = ${id} and w.handle = ${handle} and n.deleted_at is null and w.suspended_at is null
    ), ancestors(id, parent_folder_id) as (
      select f.id, f.parent_folder_id from folders f
        join target t on f.id=t.parent_folder_id and f.workspace_id=t.workspace_id
        where f.deleted_at is null
      union
      select f.id, f.parent_folder_id from folders f join ancestors a on f.id=a.parent_folder_id
        where f.workspace_id=(select workspace_id from target) and f.deleted_at is null
    )
    select t.name as title, t.content, s.access_level as level
    from target t join shares s on s.workspace_id=t.workspace_id
    where s.grantee_type='public' and s.grantee_id='*' and s.access_level in ('view','comment','edit')
      and (t.parent_folder_id is null or exists (select 1 from ancestors where parent_folder_id is null))
      and ((s.resource_type='note' and s.resource_id=t.id)
        or (s.resource_type='folder' and s.resource_id in (select id from ancestors)))
    order by case s.access_level when 'edit' then 1 when 'comment' then 2 else 3 end limit 1
  `)
  if (!row) return null
  return { title: row.title, accessLevel: row.level, html: renderMarkdownHtml(row.content, 'public') }
}
