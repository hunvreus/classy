import type { Readable } from 'node:stream'

import { sql } from 'drizzle-orm'
import { db } from '@/db'
import { user } from '@/db/auth-schema'
import { workspaces } from '@/db/app-schema'
import { ApiError } from '@/server/api-error'
import { deleteObject, readObject, writeObject } from '@/server/storage/object-store'

const AVATAR_URL_PREFIX = '/api/avatars/'
const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const AVATAR_STORAGE_PREFIX = 'avatars'

const EXT_BY_MIME: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const MIME_BY_EXT: Record<string, string> = {
  gif: 'image/gif',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

async function storeAvatarForId(id: string, file: File) {
  const ext = EXT_BY_MIME[file.type]
  if (!ext) {
    throw new ApiError(400, 'Unsupported image type. Use PNG, JPG, WEBP, or GIF.')
  }

  if (file.size > MAX_AVATAR_BYTES) {
    throw new ApiError(400, 'Image is too large. Maximum size is 2MB.')
  }

  const bytes = Buffer.from(await file.arrayBuffer())
  validateAvatarBytes(file.type, bytes)
  const filename = `${id}-${crypto.randomUUID()}.${ext}`

  await writeObject('uploads', avatarStorageKey(filename), bytes)

  return `${AVATAR_URL_PREFIX}${filename}`
}

export async function storeAvatarForUser(userId: string, file: File) {
  return storeAvatarForId(userId, file)
}

export async function storeAvatarForWorkspace(workspaceId: string, file: File) {
  return storeAvatarForId(workspaceId, file)
}

export function requireAvatarFile(formData: FormData) {
  const value = formData.get('file')
  if (!(value instanceof File)) {
    throw new ApiError(400, 'Image file is required')
  }
  return value
}

export async function readAvatarByFilename(filename: string) {
  if (!/^[a-zA-Z0-9_-]+\.[a-z]+$/.test(filename)) {
    throw new ApiError(404, 'Avatar not found')
  }

  const ext = filename.split('.').pop() ?? ''
  const contentType = MIME_BY_EXT[ext]
  if (!contentType) {
    throw new ApiError(404, 'Avatar not found')
  }

  const stream = await readObject('uploads', avatarStorageKey(filename)).catch(() => null)
  if (!stream) {
    throw new ApiError(404, 'Avatar not found')
  }

  return {
    contentType,
    file: await streamToBuffer(stream),
  }
}

export async function deleteAvatarByUrl(url: string | null | undefined) {
  const storageKey = avatarStorageKeyFromUrl(url)
  if (!storageKey) {
    return
  }

  // Older profiles and workspaces can share an avatar. A failed cleanup
  // is retried by the orphan sweep, after the profile change has committed.
  try {
    const [referenced] = await db.all(sql`
      select 1 from ${user} where ${user.image} = ${url}
      union all select 1 from ${workspaces} where ${workspaces.image} = ${url}
      limit 1
    `)
    if (!referenced) await deleteObject('uploads', storageKey)
  } catch (error) {
    console.warn('Could not clean up replaced avatar', error)
  }
}

export function avatarStorageKeyFromUrl(url: string | null | undefined) {
  const trimmed = url?.trim() ?? ''
  if (!trimmed.startsWith(AVATAR_URL_PREFIX)) {
    return null
  }

  const filename = trimmed.slice(AVATAR_URL_PREFIX.length)
  if (!/^[a-zA-Z0-9_-]+\.[a-z]+$/.test(filename)) {
    return null
  }

  return avatarStorageKey(filename)
}

function avatarStorageKey(filename: string) {
  return `${AVATAR_STORAGE_PREFIX}/${filename}`
}

function validateAvatarBytes(mimeType: string, bytes: Buffer) {
  if (mimeType === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return
  }
  if (mimeType === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return
  }
  if (mimeType === 'image/gif' && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return
  }
  if (mimeType === 'image/webp' && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return
  }
  throw new ApiError(400, 'Image bytes do not match the declared type.')
}

async function streamToBuffer(stream: Readable) {
  const chunks: Array<Buffer> = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
