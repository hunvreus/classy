import { sql } from 'drizzle-orm'
import { selectRows } from '@/db/operations'
import { normalizeWorkspaceRole } from '@/server/workspace/permissions'
import { assertUserActive } from '@/server/admin/service'
import { grantId, treeHead, type TreeDevice } from './tree'
import { syncDevice } from './sync'

export async function openWatch(authorization?: string) {
  const { id, userId, scopes } = await syncDevice(authorization)
  const device = { id, userId, scopes }
  await assertUserActive(userId)
  const { workspace, cursor } = await treeHead(userId, scopes, 'watch')
  return { device, workspace, cursor }
}

// Socket attachments hold identifiers only. Revalidate after hibernation and
// before signaling, including for devices scoped to a single subtree.
export async function watchCursors(workspace: string, devices: TreeDevice[]) {
  const result = new Map<string, string>()
  const unique = [...new Map(devices.map(device => [device.id, device])).values()]
  for (let i = 0; i < unique.length; i += 200) {
    const batch = unique.slice(i, i + 200).map(d => [d.id, d.userId, d.scopes, d.scopes.split(':')[2]])
    const rows = await selectRows<{
      id: string, userId: string, scopes: string, deleted: string | null, role: string, handle: string, config: string, revision: number
    }>(sql`
      with devices(id, uid, scope, root) as (
        select value ->> 0, value ->> 1, value ->> 2, value ->> 3 from json_each(${JSON.stringify(batch)})
      )
      select t.id, t.user_id as userId, t.scopes, m.role, w.handle, w.config, f.deleted_at as deleted,
        case when d.root='' then (select coalesce(max(revision),0) from workspace_changes where workspace_id=${workspace})
          else coalesce(h.revision,0) end as revision
      from devices d
      join api_tokens t on t.id=d.id and t.user_id=d.uid and t.scopes=d.scope and t.revoked_at is null
      join user u on u.id=t.user_id and u.suspended_at is null
      join members m on m.workspace_id=${workspace} and m.user_id=u.id
      join workspaces w on w.id=m.workspace_id and w.suspended_at is null
      left join folders f on f.id=d.root and f.workspace_id=w.id
      left join drive_folder_heads h on h.folder_id=f.id
      where (d.root='' or f.id is not null) and coalesce(json_extract(w.config,'$.localSync'),1) <> 0
    `)
    for (const row of rows) {
      if (row.scopes.split(':')[1] !== workspace) continue
      if (row.deleted) {
        result.set(row.id, 'trashed')
        continue
      }
      const grant = await grantId(row.userId, row.scopes, normalizeWorkspaceRole(row.role), row.handle, JSON.parse(row.config))
      result.set(row.id, grant + '.' + row.revision)
    }
  }
  return result
}

export function affectsDrive(type: string) {
  return type === 'entries.invalidate' || type.startsWith('entry.')
}
