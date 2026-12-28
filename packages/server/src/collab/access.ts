import { sql, type SQL } from 'drizzle-orm'

import { selectRows } from '@/db/operations'
import { leaseExists } from '@/server/jobs/service'
import type { Rewrite } from './protocol'
import type { ActorRef } from '@/server/actors'

// Check the sender and silent recipients together, even if invalidation was
// missed. Only a live, same-workspace chain reaching the root can grant access.
export async function roomEditors(noteId: string, userIds: Iterable<string>) {
  const ids = [...new Set(userIds)]
  if (!ids.length) return new Map<string, string>()
  const [editors] = await readRoomEditors([{ noteId, userIds: ids }])
  return editors
}

export type RoomCheck = { noteId: string; userIds: string[] }

// Keep the request index through every ancestor and grant lookup. Two rooms
// can have the same peers, or ask about the same note with different peers.
export async function readRoomEditors(checks: readonly RoomCheck[]) {
  const editors = checks.map(() => new Map<string, string>())
  const rows = await selectRows<{ slot: number; id: string; workspace: string }>(roomEditorQuery(checks))
  for (const row of rows) editors[row.slot].set(row.id, row.workspace)
  return editors
}

function roomEditorQuery(checks: readonly RoomCheck[]) {
  const peers = sql`cross join json_each(${JSON.stringify(checks.map(c => c.userIds))}, '$[' || root.slot || ']') peer
    join "user" u on u.id = peer.value`
  return editorQuery(checks.map(c => c.noteId), peers, true)
}

// A personal connection can use its owner's explicit grants, never a public link.
function agentEditorQuery(noteId: string, agentId: string) {
  const owner = sql`join agents a on a.id = ${agentId} and a.access = 'edit' and a.revoked_at is null
    join "user" u on u.id = a.owner_user_id
    join workspaces w on w.id = root.workspace and coalesce(json_extract(w.config, '$.integrations'), 'edit') = 'edit'
      and (a.selected_workspaces is null or exists (select 1 from json_each(a.selected_workspaces) where value = w.id))
      and not exists (select 1 from workspace_connections c
        where c.agent_id = a.id and c.workspace_id = w.id and c.blocked_at is not null)`
  return editorQuery([noteId], owner, false)
}

function editorQuery(noteIds: string[], principals: SQL, allowPublic: boolean) {
  return sql`
    with recursive scope(slot, kind, id, parent, workspace) as (
      select request.key, 'note', n.id, n.parent_folder_id, n.workspace_id
      from json_each(${JSON.stringify(noteIds)}) request
      cross join notes n on n.id = request.value
      join workspaces w on w.id = n.workspace_id
      where n.deleted_at is null and n.locked = 0 and w.suspended_at is null
      union
      select child.slot, 'folder', f.id, f.parent_folder_id, child.workspace
      from scope child join folders f on f.id = child.parent and f.workspace_id = child.workspace
      where f.deleted_at is null
    )
    select root.slot, u.id, root.workspace
    from scope root
    ${principals}
    where root.parent is null and u.suspended_at is null
      and (exists (
        select 1 from members m where m.workspace_id = root.workspace and m.user_id = u.id
          and m.role in ('owner', 'admin', 'member')
      ) or exists (
        select 1 from scope r cross join shares s
        where r.slot = root.slot and s.workspace_id = r.workspace and s.resource_type = r.kind and s.resource_id = r.id
          and (s.grantee_type, s.grantee_id) in (values ('user', u.id)${allowPublic ? sql`, ('public', '*')` : sql.empty()})
          and s.access_level in ('edit', 'full_access')
      ))
  `
}

// A repair is a new edit. Closed notes include this guard in the D1 batch.
export function rewriteGuard(noteId: string, actor: ActorRef, lease?: Rewrite['lease']) {
  const editor = actor.kind === 'agent'
    ? agentEditorQuery(noteId, actor.agentId)
    : roomEditorQuery([{ noteId, userIds: [actor.userId] }])
  return sql`exists (${editor})${lease ? sql` and ${leaseExists(lease)}` : sql.empty()}`
}

export async function canRewrite(
  noteId: string, actor: ActorRef, editors: ReadonlyMap<string, string>, lease?: Rewrite['lease'],
) {
  if (actor.kind === 'user' && !lease) return editors.has(actor.userId)
  const [row] = await selectRows(sql`select 1 as allowed where ${rewriteGuard(noteId, actor, lease)}`)
  return Boolean(row)
}
