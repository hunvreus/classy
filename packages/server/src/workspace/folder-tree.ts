import { sql } from 'drizzle-orm'
import { folders } from '@/db/app-schema'

// All statements in a mutation must traverse the same tree. Update folders
// last because changing their trash status also changes the membership test.
export function folderTree(workspaceId: string, folderId: string, removedAt?: string) {
  return sql`
    with recursive folder_tree(id) as (
      select id from ${folders}
      where workspace_id = ${workspaceId} and id = ${folderId}
        and ${removedAt ? sql`deleted_at = ${removedAt}` : sql`deleted_at is null`}
      union
      select child.id from ${folders} child
      join folder_tree on child.parent_folder_id = folder_tree.id
      where child.workspace_id = ${workspaceId}
        and ${removedAt ? sql`child.deleted_at is not null` : sql`child.deleted_at is null`}
    )
  `
}
