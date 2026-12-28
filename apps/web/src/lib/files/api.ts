import { fetchJson } from '@/lib/http'

export type UploadedFile = {
  id: string
  name: string
  href: string
  path: string
  parentFolderId: string | null
  kind: 'image' | 'document' | 'audio' | 'video'
  mimeType: string
  size: number
  state: 'reserved' | 'uploading' | 'ready' | 'failed' | 'deleted'
}

export type ResolvedFile = UploadedFile & {
  renderUrl: string
  resolvedPath: string
}

const pendingFiles = new Map<string, Promise<ResolvedFile>>()

export function reserveNoteFile(input: {
  owner?: string
  file: File
  noteId: string
  workspaceId: string
}) {
  return fetchJson<UploadedFile>(`/api/workspaces/${input.workspaceId}/files/reserve`, {
    body: JSON.stringify({
      contentType: input.file.type || null,
      fileName: input.file.name,
      noteId: input.noteId,
      size: input.file.size,
    }),
    headers: { 'Content-Type': 'application/json', ...(input.owner ? { 'X-Classy-Account': input.owner } : {}) },
    method: 'POST',
  })
}

const uploads = new EventTarget()

export function onFileUploaded(workspaceId: string, refresh: () => void) {
  uploads.addEventListener(workspaceId, refresh)
  return () => uploads.removeEventListener(workspaceId, refresh)
}

export async function uploadReservedFile(workspaceId: string, fileId: string, file: File, owner?: string) {
  const formData = new FormData()
  formData.set('file', file)

  const fileData = await fetchJson<UploadedFile>(`/api/workspaces/${workspaceId}/files/${fileId}/content`, {
    body: formData,
    headers: owner ? { 'X-Classy-Account': owner } : undefined,
    method: 'POST',
  })
  uploads.dispatchEvent(new Event(workspaceId))
  return fileData
}

export async function deleteFile(workspaceId: string, fileId: string, owner?: string) {
  const response = await fetch(`/api/workspaces/${workspaceId}/files/${fileId}`, {
    body: JSON.stringify({ trashed: true }),
    headers: { 'Content-Type': 'application/json', ...(owner ? { 'X-Classy-Account': owner } : {}) },
    method: 'PATCH',
  })

  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.error === 'string' ? error.error : `Request failed: ${response.status}`)
  }
}

export function resolveWorkspaceFile(input: {
  href: string
  noteId: string
  workspaceId: string
}) {
  const cacheKey = `${input.workspaceId}:${input.noteId}:${input.href}`
  const cached = pendingFiles.get(cacheKey)
  if (cached) return cached

  const search = new URLSearchParams({
    href: input.href,
    noteId: input.noteId,
  })

  const request = fetchJson<ResolvedFile>(`/api/workspaces/${input.workspaceId}/files/resolve?${search}`)
    .finally(() => pendingFiles.delete(cacheKey))
  pendingFiles.set(cacheKey, request)
  return request
}
