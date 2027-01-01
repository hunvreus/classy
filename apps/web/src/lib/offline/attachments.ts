import { toast } from 'sonner'
import { withImageAlt } from '@/lib/editor/image-markdown'
import { formatUploadedFileLink, type LinkFormatOptions } from '@/lib/editor/link-format'
import { reserveNoteFile, uploadReservedFile, type UploadedFile } from '@/lib/files/api'
import { HttpError } from '@/lib/http'
import { accountId, uploadsCacheName } from './storage'

type Metadata = { workspaceId: string, format: LinkFormatOptions, alt?: string, reservation?: UploadedFile, link?: string }
export const missingAttachment = '[Missing attachment]'
const markerPattern = /<!-- classy-upload:([a-f0-9-]{36}) -->/g
const path = (note: string, id: string) => '/offline/attachments/' + note + '/' + id

export async function stageAttachment(workspaceId: string, note: string, file: File, format: LinkFormatOptions) {
  const owner = accountId()
  if (!owner || !('caches' in window)) throw new Error('Offline storage unavailable')
  const id = crypto.randomUUID()
  const cache = await caches.open(uploadsCacheName(owner))
  const body = new FormData()
  body.set('file', file)
  body.set('metadata', JSON.stringify({ workspaceId, format }))
  const key = path(note, id)
  await cache.put(key, new Response(body))
  return { marker: '<!-- classy-upload:' + id + ' -->', discard: () => cache.delete(key) }
}

async function ensureUpload(user: string, workspace: string, row: UploadedFile, file: File) {
  const url = '/api/workspaces/' + workspace + '/files/' + row.id + '/content'
  const check = await fetch(url, { headers: { 'X-Classy-Account': user }, cache: 'no-store' })
  await check.body?.cancel()
  if (check.status === 404) {
    const ready = await uploadReservedFile(workspace, row.id, file, user)
    return ready.path === row.path ? row : ready
  }
  if (!check.ok) throw new Error('Cannot verify attachment')
  return row
}

async function attachmentLink(cache: Cache, user: string, note: string, id: string) {
  const key = path(note, id)
  const body = await (await cache.match(key))?.formData()
  const file = body?.get('file')
  if (!body || !(file instanceof File)) return null
  const data = JSON.parse(String(body.get('metadata'))) as Metadata
  if (data.link) return data.link

  const persist = async () => {
    body.set('metadata', JSON.stringify(data))
    await cache.put(key, new Response(body))
  }
  const reserve = async () => {
    const row = await reserveNoteFile({ file, workspaceId: data.workspaceId, noteId: note, owner: user })
    data.reservation = row
    await persist()
    return row
  }

  const previous = data.reservation
  let row = previous ?? await reserve()
  try {
    row = await ensureUpload(user, data.workspaceId, row, file)
  } catch (error) {
    // Renew an expired reservation only when the upload confirms it is missing.
    if (!previous || !(error instanceof HttpError) || error.status !== 404) throw error
    row = await ensureUpload(user, data.workspaceId, await reserve(), file)
  }
  const link = formatUploadedFileLink(row.name, row.href, row.path, row.mimeType, data.format)
  data.link = data.alt == null ? link : withImageAlt(link, data.alt)
  await persist()
  return data.link
}

function attachmentIds(text: string) {
  return new Set(Array.from(text.matchAll(markerPattern), match => match[1]))
}

export async function resolveAttachments(user: string, note: string, text: string) {
  const ids = [...attachmentIds(text)]
  let missing = false
  if (!ids.length) return { text, ids, missing }
  const cache = await caches.open(uploadsCacheName(user))
  const links = new Map<string, string>()
  for (const id of ids) {
    if (accountId() !== user) throw new Error('Account changed')
    const link = await attachmentLink(cache, user, note, id)
    if (link === null) missing = true
    links.set(id, link ?? missingAttachment)
  }
  return { text: text.replace(markerPattern, (marker, id: string) => links.get(id) ?? marker), ids, missing }
}

export async function clearAttachments(user: string, note: string, ids: string[], retained = '') {
  if (!ids.length || accountId() !== user) return
  const keep = attachmentIds(retained)
  try {
    const cache = await caches.open(uploadsCacheName(user))
    for (const id of ids) if (!keep.has(id)) await cache.delete(path(note, id))
  } catch {
    toast.warning('Note synced. Some local attachment copies could not be removed.', { id: 'attachment-cleanup' })
  }
}
