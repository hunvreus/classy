import { and, eq, isNull, sql } from 'drizzle-orm'
import { markdownFilename } from '@classy/contracts/drive'
import { byteLength, selectRows, type Transaction } from '@/db/operations'
import { apiTokens, user } from '@/db/auth-schema'
import { members, notes, workspaces } from '@/db/app-schema'
import { ApiError } from '@/server/api'
import { listFolderAncestors, requireWorkspaceMembership } from '@/server/workspace/permissions'
import { folderChain } from '@/server/workspace/path'
import { digest } from './room'

export function treeScope(workspace: string, folder?: string) {
  return 'tree:' + workspace + ':' + (folder ?? '')
}

function chain(rows: Map<string, { parentFolderId: string | null, name: string }>, parent: string | null, root: string) {
  const seen = new Set<string>()
  const path = []
  while (parent && parent !== root) {
    if (seen.has(parent)) throw new ApiError(409, 'Folder cycle')
    seen.add(parent)
    const row = rows.get(parent)
    if (!row) return null
    path.unshift(row.name)
    parent = row.parentFolderId
  }
  return (parent ?? '') === root ? path : null
}

export async function requireInTree(user: string, scope: string, note: { workspaceId: string, parentFolderId: string | null }) {
  const [type, workspace, root] = scope.split(':')
  if (type !== 'tree' || workspace !== note.workspaceId) throw new ApiError(403, 'Outside sync folder')
  const membership=await requireWorkspaceMembership(user, workspace)
  if(membership.workspace.config.localSync===false) throw new ApiError(403,"File sync is disabled for this workspace.")
  if (!root) return membership.workspace.config
  const ancestors = await listFolderAncestors(workspace, note.parentFolderId, {})
  if (!ancestors.includes(root)) throw new ApiError(403, 'Outside sync folder')
  return membership.workspace.config
}

// Compute the version and byte length against the same durable snapshot.
// Room revisions include live edits and are independent of the workspace journal.
const stamp = sql`notes.updated_at || '/' || coalesce((select max(revision) from workspace_changes
  where workspace_id=notes.workspace_id and kind='note' and entry_id=notes.id), 0)`

export async function noteStamp(file: string, content: string) {
  const [row] = await selectRows<{ updated: string }>(sql`
    select ${stamp} as updated from notes where id=${file} and deleted_at is null and content=${content}
  `)
  return row?.updated
}

export async function treeHead(user: string, scope: string, mode: 'read' | 'watch' = 'read') {
  const [type, workspace, root] = scope.split(':')
  if (type !== 'tree') throw new ApiError(403, 'Folder token required')
  const { workspace: space, role } = await requireWorkspaceMembership(user, workspace)
  if (space.config.localSync === false) throw new ApiError(403, 'File sync is disabled for this workspace.')
  const [row] = await selectRows<{ revision: number, structure?: number, deleted?: string }>(root
    ? sql`select coalesce(h.revision, 0) as revision, coalesce(h.structure, 0) as structure, f.deleted_at as deleted from folders f
        left join drive_folder_heads h on h.folder_id=f.id
        where f.id=${root} and f.workspace_id=${workspace}`
    : sql`select coalesce(max(revision), 0) as revision from workspace_changes where workspace_id=${workspace}`)
  if (!row) throw new ApiError(404, 'Missing folder')
  if (row.deleted && mode === 'read') throw new ApiError(409, 'Sync folder is in the trash. Restore it to resume syncing.')
  const grant = await grantId(user, scope, role, space.handle, space.config)
  return { workspace, root, handle: space.handle, grant, structure: row.structure, revision: row.revision, cursor: row.deleted ? 'trashed' : grant + '.' + row.revision }
}

export function grantId(user: string, scope: string, role: string, handle: string, config: unknown) {
  return digest(JSON.stringify([user, scope, role, handle, config]))
}

type Head = Awaited<ReturnType<typeof treeHead>>

// A gap can also mean purge removed earlier rows inside the retention window.
// Folder moves change descendant paths, so fall back to an authorized snapshot.
async function changed(head: Head, since: string) {
  const [grant, raw] = since.split('.')
  const start = Number(raw)
  const count = head.revision - start
  if (grant !== head.grant || !Number.isSafeInteger(start) || start < 0 || count <= 0 || count > 4096) return
  if (head.structure && head.structure > start) return
  // With no structural changes under this root, current ancestry is valid
  // for every surviving entry. Unrelated purges can leave harmless gaps.
  if (head.root) {
    const rows = await selectRows<{ id: string }>(sql`
        with recursive changed(id, parent) as (
          select entry_id, parent_id from workspace_changes
          where workspace_id=${head.workspace} and revision > ${start} and revision <= ${head.revision}
            and kind <> 'folder' and action in ('create','edit')
          union
          select c.id, f.parent_folder_id from changed c join folders f on f.id=c.parent
          where c.parent <> ${head.root} and f.workspace_id=${head.workspace}
        )
        select distinct id from changed where parent=${head.root}
          and (select max(revision) from workspace_changes where workspace_id=${head.workspace}) <= ${start + 4096}
        limit 513`)
    return rows.length && rows.length <= 512 ? rows.map(row => row.id) : undefined
  }
  const rows = await selectRows<{ kind: string, id: string, action: string }>(sql`
        select kind, entry_id as id, action from workspace_changes
        where workspace_id=${head.workspace} and revision > ${start} and revision <= ${head.revision}`)
  if (rows.length !== count) return
  if (rows.some(row => row.kind === 'folder' || !['create', 'edit'].includes(row.action))) return
  // Bound both JSON parameters (changed entries and their parent IDs).
  const ids = [...new Set(rows.map(row => row.id))]
  return ids.length <= 512 ? ids : undefined
}

export async function readTree(user: string, scope: string, since?: string) {
  const head = await treeHead(user, scope)
  if (since === head.cursor) return null
  const ids = since ? await changed(head, since) : undefined
  const tree = await entries(scope, head, ids)
  if (ids) {
    // Missing rows can mean a pending upload, removal or scope change.
    const visible = new Set([...tree.files, ...tree.media].map(item => item.id))
    if (ids.some(id => !visible.has(id))) return manifest(user, scope)
    return { ...tree, base: since }
  }
  return tree
}

export async function manifest(user: string, scope: string) {
  return entries(scope, await treeHead(user, scope))
}

// Tree devices require active membership. Members have full workspace visibility,
// narrowed by the device root. No direct-share or historical paths are exported.
async function entries(scope: string, head: Head, ids?: string[]) {
  const { workspace, root, handle, cursor } = head
  // Keep each recursive step on the (workspace, parent) index. SQLite can
  // otherwise scan every active sibling for each folder.
  const subtree = sql`with recursive subtree(id) as (
    select id from folders where id=${root} and workspace_id=${workspace} and deleted_at is null
    union select f.id from subtree s cross join folders f on f.parent_folder_id=s.id
    where f.workspace_id=${workspace} and f.deleted_at is null
  ) select id from subtree`
  const subset = ids ? sql`and id in (select value from json_each(${JSON.stringify(ids)}))`
    : root ? sql`and parent_folder_id in (${subtree})` : sql``
  const [revisions, assets] = await Promise.all([
    selectRows<{ id: string, parent: string | null, name: string, updated: string, size: number }>(sql`
      select id, parent_folder_id as parent, name, ${byteLength(notes.content)} as size, ${stamp} as updated
      from notes where workspace_id=${workspace} and deleted_at is null ${subset}
    `),
    selectRows<{ id: string, parent: string | null, name: string, size: number, revision: number }>(sql`
      select id, parent_folder_id as parent, name, size, (select max(revision) from workspace_changes
        where workspace_id=${workspace} and kind='file' and entry_id=f.id) as revision
      from files f where workspace_id=${workspace} and deleted_at is null and state='ready' ${subset}
    `),
  ])
  const selected = ids ? sql`with recursive path(id) as (
      select value from json_each(${JSON.stringify([...revisions, ...assets].map(row => row.parent))})
      union select f.parent_folder_id from path p cross join folders f on p.id=f.id
      where f.workspace_id=${workspace} and f.id<>${root} and f.deleted_at is null
    ) select id from path` : root ? subtree : undefined
  const rows = await selectRows<{ id: string, name: string, parentFolderId: string | null }>(sql`
    select f.id, f.name, f.parent_folder_id as parentFolderId
    from ${selected ? sql`(${selected}) s cross join folders f on f.id=s.id` : sql`folders f`}
    where f.workspace_id=${workspace} and f.deleted_at is null`)
  const folders = new Map(rows.map(row => [row.id, row]))
  const files = revisions.flatMap(({ parent, ...note }) => {
    const parents = chain(folders, parent, root)
    return parents ? [{ ...note, parents, name: markdownFilename(note.name, note.id) }] : []
  })
  const media = assets.flatMap(({ parent, ...asset }) => {
    const parents = chain(folders, parent, root)
    return parents && asset.revision ? [{ ...asset, parents }] : []
  })
  const directories = [{ id: root || null, parents: [] as string[] }]
  for (const folder of folders.values()) {
    if (folder.id === root) continue
    const parents = chain(folders, folder.id, root)
    if (parents) directories.push({ id: folder.id, parents })
  }
  return { scope, handle, cursor, files, media, directories }
}

export type TreeDevice = { id: string, scopes: string, userId: string }

export async function requireTreeGrant(
  tx: Transaction,
  device: TreeDevice,
  parentFolderId: string | null,
) {
  const { scopes, userId } = device
  const [type, workspaceId, root] = scopes.split(':')
  if (type !== 'tree') throw new ApiError(403, 'Folder token required')
  // Check the grant and parent chain in the same transaction as publication.
  const [workspace] = await tx.select({ config: workspaces.config }).from(apiTokens)
    .innerJoin(user, eq(user.id, apiTokens.userId))
    .innerJoin(members, and(eq(members.workspaceId, workspaceId), eq(members.userId, user.id)))
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(
      eq(apiTokens.id, device.id), eq(apiTokens.userId, userId), eq(apiTokens.scopes, scopes),
      isNull(apiTokens.revokedAt), isNull(user.suspendedAt), isNull(workspaces.suspendedAt),
    ))
  if (!workspace || workspace.config.localSync === false) throw new ApiError(403, 'Device access denied')
  try {
    const chain = await folderChain(workspaceId, parentFolderId, tx)
    if (root && !chain.some(folder => folder.id === root)) throw new ApiError(403, 'Outside sync folder')
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new ApiError(403, 'Missing folder')
    throw error
  }
  return workspace.config
}
