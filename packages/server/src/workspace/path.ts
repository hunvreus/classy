import { and, eq, isNull, sql } from 'drizzle-orm'

import { ApiError } from '@/server/api-error'
import { db } from '@/db'
import { folders } from '@/db/app-schema'

type Reader = Pick<typeof db, 'query'>

export async function requireActiveFolder(workspaceId: string, folderId: string | null, reader: Reader) {
  if (!folderId) return
  const folder = await reader.query.folders.findFirst({
    where: and(eq(folders.workspaceId, workspaceId), eq(folders.id, folderId), isNull(folders.deletedAt)),
    columns: { id: true },
  })
  if (!folder) throw new ApiError(404, 'Folder not found')
}

export async function folderPath(workspaceId: string, folderId: string | null, reader: Reader = db) {
  const chain = await folderChain(workspaceId, folderId, reader)
  return chain.map(folder => folder.name).reverse().join('/')
}

export async function folderChain(workspaceId: string, folderId: string | null, reader: Reader) {
  if (!folderId) return []

  const rows = await reader.query.folders.findMany({
    where: and(eq(folders.workspaceId, workspaceId), isNull(folders.deletedAt), sql`${folders.id} in (
      with recursive ancestors(id) as (
        select ${folderId}
        union
        select parent_folder_id from folders f join ancestors a on f.id = a.id
        where f.workspace_id = ${workspaceId} and f.deleted_at is null
      )
      select id from ancestors
    )`),
    columns: { id: true, name: true, parentFolderId: true },
  })
  const byId = new Map(rows.map((row) => [row.id, row]))
  const chain: typeof rows = []
  const seen = new Set<string>()
  let cursor: string | null = folderId

  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const folder = byId.get(cursor)
    if (!folder) throw new ApiError(404, 'Folder not found')
    chain.push(folder)
    cursor = folder.parentFolderId
  }

  if (cursor) throw new ApiError(409, 'Invalid folder hierarchy')
  return chain
}
