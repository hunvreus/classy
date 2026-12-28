import { newFileKey } from '@/server/files/objects'
import { Readable } from 'node:stream'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '@/db'
import { files } from '@/db/app-schema'
import { run, selectRows } from '@/db/operations'
import { id as identifier } from '@classy/contracts/drive'
import { deployment } from '@/server/deployment'
import { runUniqueMutation } from '@/server/db-errors'
import { notifyFileChange } from '@/server/refs/indexing'
import { reconcileTargetRefs } from '@/server/refs/service'
import { requireFolderAccess } from '@/server/workspace/permissions'
import { folderPath } from '@/server/workspace/path'
import { ApiError } from '@/server/api'
import { validateReplacement } from '@/server/files/service'
import { assertFileBytes, validateDriveFile } from '@/server/files/validation'
import { deleteObject, headObject, readObject, readObjectPrefix, writeObjectStream } from '@/server/storage/object-store'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { digest } from './room'
import { requireInTree, requireTreeGrant, type TreeDevice } from './tree'

function expectedRevision(request: Request) {
  const value = request.headers.get('if-match')?.match(/^"([1-9]\d*)"$/)?.[1]
  if (!value || !Number.isSafeInteger(Number(value))) throw new ApiError(400, 'Expected an attachment revision')
  return Number(value)
}

async function current(device: TreeDevice, id: string) {
  const [type, workspace] = device.scopes.split(':')
  if (type !== 'tree') throw new ApiError(403, 'Folder token required')
  const [row] = await selectRows<{ workspaceId: string, parentFolderId: string | null, name: string, key: string, revision: number }>(sql`
    select name, workspace_id as workspaceId, parent_folder_id as parentFolderId, storage_key as key,
      (select max(revision) from workspace_changes where workspace_id=${workspace}
        and kind='file' and entry_id=${id}) as revision
    from files where id=${id} and workspace_id=${workspace} and deleted_at is null and state='ready'
  `)
  if (!row) throw new ApiError(404, 'Missing attachment')
  await requireInTree(device.userId, device.scopes, row)
  return row
}

export async function attachment(device: TreeDevice, id: string, request: Request) {
  const row = await current(device, id)
  if (request.headers.has('if-match') && expectedRevision(request) !== row.revision) {
    throw new ApiError(409, 'Attachment changed')
  }
  const stream = Readable.toWeb(await readObject('uploads', row.key)) as unknown as ReadableStream<Uint8Array>
  return new Response(stream, { headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment',
    'Cache-Control': 'private, no-store',
    ETag: `"${row.revision}"`,
  } })
}

export async function replaceAttachment(device: TreeDevice, id: string, request: Request) {
  const { workspaceId, revision } = await current(device, id)
  if (expectedRevision(request) !== revision) throw new ApiError(409, 'Attachment changed')
  const size = Number(request.headers.get('content-length'))
  if (!request.body || request.headers.has('transfer-encoding') || request.headers.has('content-encoding')) {
    throw new ApiError(400, 'Send raw attachment bytes with a known length')
  }
  const row = await validateReplacement(device.userId, workspaceId, id, size)
  const key = newFileKey(workspaceId, id)
  await stage(request.body, key, size, row.mimeType)
  // Never remove a staged object after a commit attempt. A lost response may
  // mean it is already live. Orphan cleanup reclaims unreferenced objects.
  await db.transaction(async tx => {
    const existing = await tx.query.files.findFirst({ where: and(
      eq(files.id, id), eq(files.workspaceId, workspaceId), isNull(files.deletedAt), eq(files.state, 'ready'),
      sql`(select max(revision) from workspace_changes where workspace_id=${workspaceId}
          and kind='file' and entry_id=${id}) = ${revision}`,
    ) })
    if (!existing) throw new ApiError(409, 'Attachment changed')
    await requireTreeGrant(tx, device, existing.parentFolderId)
    await deployment.checkCapacity?.(tx, workspaceId, { type: 'file', size, replace: id })
    await tx.update(files).set({
      storageKey: key, size, updatedAt: new Date().toISOString(),
    }).where(eq(files.id, id))
  })
  publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId })
  await notifyFileChange(workspaceId, id)
  const result = await current(device, id)
  if (result.key !== key) throw new ApiError(409, 'Attachment changed again')
  return { revision: result.revision }
}

async function stage(body: ReadableStream<Uint8Array>, key: string, size: number, mimeType: string) {
  try {
    await writeObjectStream('uploads', key, body, size)
    const metadata = await headObject('uploads', key)
    if (metadata.contentLength !== size) throw new ApiError(400, 'Incomplete attachment')
    assertFileBytes(await readObjectPrefix('uploads', key, Math.min(size, 2048)), mimeType)
  } catch (error) {
    await deleteObject('uploads', key).catch(() => {})
    throw error
  }
}

export async function createAttachment(device: TreeDevice, request: Request) {
  const [scope, workspaceId] = device.scopes.split(':')
  if (scope !== 'tree') throw new ApiError(403, 'Folder token required')
  const query = new URL(request.url).searchParams
  const op = identifier.parse(query.get('op'))
  const parentFolderId = identifier.nullable().parse(query.get('parent'))
  const name = (query.get('name') ?? '').normalize()
  const check = query.has('check')
  const size = Number(check ? query.get('check') : request.headers.get('content-length'))
  const config = await requireInTree(device.userId, device.scopes, { workspaceId, parentFolderId })
  if (parentFolderId) await requireFolderAccess(device.userId, parentFolderId, 'edit')
  const type = validateDriveFile(name, size, config.files?.allowed)
  if (check) {
    const [existing] = await selectRows<{ id: string, size: number, revision: number, replay: number }>(sql`
      select id, size, (select max(revision) from workspace_changes where workspace_id=${workspaceId}
          and kind='file' and entry_id=files.id) as revision,
        exists(select 1 from sync_attachment_creates where device=${device.id}
          and operation=${op} and file_id=files.id and storage_key=files.storage_key
          and files.name=${name} and files.state='ready') as replay
      from files where workspace_id=${workspaceId} and parent_folder_id is ${parentFolderId}
        and lower(name)=lower(${name}) and deleted_at is null limit 1`)
    if (existing) {
      if (!existing.replay) throw new ApiError(409, 'File name already in use')
      const { id, revision, size } = existing
      return { allowed: true, created: { id, revision, size } }
    }
    await deployment.checkCapacity?.(db, workspaceId, { type: 'file', size })
    return { allowed: true }
  }
  if (!request.body || request.headers.has('transfer-encoding') || request.headers.has('content-encoding')) {
    throw new ApiError(400, 'Send raw attachment bytes with a known length')
  }
  const id = crypto.randomUUID()
  const key = newFileKey(workspaceId, id)
  const hash = request.headers.get('x-classy-sha256')
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw new ApiError(400, 'Missing file fingerprint')
  const fingerprint = await digest(JSON.stringify([parentFolderId, name, size, hash]))
  async function replay() {
    const [receipt] = await selectRows<{ file_id: string, storage_key: string, fingerprint: string }>(sql`
      select file_id, storage_key, fingerprint from sync_attachment_creates
      where device=${device.id} and operation=${op}`)
    if (!receipt) return
    const row = await current(device, receipt.file_id)
    if (receipt.fingerprint !== fingerprint || row.key !== receipt.storage_key || row.parentFolderId !== parentFolderId || row.name !== name) {
      throw new ApiError(409, 'Creation base changed')
    }
    return { id: receipt.file_id, revision: row.revision }
  }
  const existing = await replay()
  if (existing) return existing
  await stage(request.body, key, size, type.mimeType)
  const now = new Date().toISOString()
  try {
    await runUniqueMutation(() => db.transaction(async tx => {
      const latest = await requireTreeGrant(tx, device, parentFolderId)
      validateDriveFile(name, size, latest.files?.allowed)
      const parent = await folderPath(workspaceId, parentFolderId, tx)
      const path = parent ? parent + '/' + name : name
      await deployment.checkCapacity?.(tx, workspaceId, { type: 'file', size })
      await run(tx, sql`insert into sync_attachment_creates(device, operation, fingerprint, file_id, storage_key)
        values (${device.id}, ${op}, ${fingerprint}, ${id}, ${key})`)
      await tx.insert(files).values({
        id, workspaceId, parentFolderId, name, path, kind: type.kind, mimeType: type.mimeType,
        size, storageKey: key, state: 'ready', createdByUserId: device.userId, createdAt: now, updatedAt: now,
      })
    }), 'File name already in use')
  } catch (error) {
    const concurrent = await replay()
    if (concurrent) return concurrent
    throw error
  }
  publishWorkspaceEvent({ type: 'entries.invalidate', workspaceId })
  await reconcileTargetRefs({ actor: { kind: 'user', userId: device.userId, desktop: true }, workspaceId, aliases: [name] })
  await notifyFileChange(workspaceId, id)
  return replay()
}
