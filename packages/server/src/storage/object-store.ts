import { createReadStream, createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

import { ApiError } from '@/server/api-error'

export type ObjectBucket = 'exports' | 'imports' | 'uploads'

export type ObjectHead = {
  contentLength: number | null
  contentType: string | null
}

export type ObjectListItem = {
  key: string
  lastModified: Date | null
}

const LOCAL_STORAGE_ROOT = localStorageRoot()
const LOCAL_DIR_BY_BUCKET: Record<ObjectBucket, string> = {
  exports: join(LOCAL_STORAGE_ROOT, 'exports'),
  imports: join(LOCAL_STORAGE_ROOT, 'imports'),
  uploads: join(LOCAL_STORAGE_ROOT, 'workspaces'),
}

function localStorageRoot() {
  const configured = process.env.APP_STORAGE_LOCAL_ROOT?.trim()
  const root = configured ? resolve(configured) : join(process.cwd(), '.data')
  const poolId = configured ? process.env.VITEST_POOL_ID?.trim() : null
  return poolId ? join(root, `pool-${poolId}`) : root
}

export function pathForObjectKey(bucket: ObjectBucket, key: string) {
  const segments = safeObjectKeySegments(key)
  return join(LOCAL_DIR_BY_BUCKET[bucket], ...segments)
}

export async function writeObject(bucket: ObjectBucket, key: string, content: Buffer | Uint8Array | string) {
  const target = pathForObjectKey(bucket, key)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
}

export async function writeObjectStream(bucket: ObjectBucket, key: string, stream: ReadableStream<Uint8Array>, size: number) {
  const body = Readable.fromWeb(stream as NodeReadableStream<Uint8Array>)
  const target = pathForObjectKey(bucket, key)
  await mkdir(dirname(target), { recursive: true })
  await pipeline(body, async function* limit(source) {
    let remaining = size
    for await (const chunk of source) {
      remaining -= chunk.byteLength
      if (remaining < 0) throw new ApiError(400, 'Attachment exceeded declared size')
      yield chunk
    }
    if (remaining !== 0) throw new ApiError(400, 'Incomplete attachment')
  }, createWriteStream(target, { flags: 'wx' }))
}

export async function writeObjectFromFile(bucket: ObjectBucket, key: string, filePath: string) {
  const target = pathForObjectKey(bucket, key)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(filePath, target)
}

export async function readObject(bucket: ObjectBucket, key: string): Promise<Readable> {
  const path = pathForObjectKey(bucket, key)
  await access(path).catch((error) => {
    throw mapObjectReadError(error)
  })
  return createReadStream(path)
}

export async function deleteObject(bucket: ObjectBucket, key: string) {
  await unlink(pathForObjectKey(bucket, key)).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
}

export async function copyObject(bucket: ObjectBucket, oldKey: string, nextKey: string) {
  if (oldKey === nextKey) {
    return
  }

  const from = pathForObjectKey(bucket, oldKey)
  const to = pathForObjectKey(bucket, nextKey)
  await mkdir(dirname(to), { recursive: true })
  try {
    await copyFile(from, to)
  } catch (error) {
    throw mapObjectReadError(error)
  }
}

export async function headObject(bucket: ObjectBucket, key: string): Promise<ObjectHead> {
  const path = pathForObjectKey(bucket, key)
  const file = await stat(path).catch((error) => {
    throw mapObjectReadError(error)
  })
  return {
    contentLength: file.size,
    contentType: null,
  }
}

export async function* listObjects(bucket: ObjectBucket): AsyncGenerator<ObjectListItem> {
  async function* walk(directory: string, prefix: string): AsyncGenerator<ObjectListItem> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return []
    })
    for (const entry of entries) {
      const file = join(directory, entry.name)
      const key = prefix + entry.name
      if (entry.isDirectory()) {
        yield* walk(file, key + '/')
      } else if (entry.isFile()) {
        const data = await stat(file).catch(error => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (data) yield { key, lastModified: data.mtime }
      }
    }
  }
  yield* walk(LOCAL_DIR_BY_BUCKET[bucket], '')
}

export async function readObjectPrefix(bucket: ObjectBucket, key: string, bytes: number): Promise<Buffer> {
  if (bytes <= 0) {
    return Buffer.alloc(0)
  }

  const stream = createReadStream(pathForObjectKey(bucket, key), { end: bytes - 1 })
  return streamToBuffer(stream, bytes)
}

function safeObjectKeySegments(key: string) {
  const segments = key.split('/')
  if (segments.length === 0 || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new ApiError(400, 'Invalid storage key')
  }
  return segments
}

async function streamToBuffer(stream: Readable, maxBytes: number) {
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    chunks.push(buffer)
    if (total >= maxBytes) {
      break
    }
  }
  return Buffer.concat(chunks).subarray(0, maxBytes)
}

function mapObjectReadError(error: unknown) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
    return new ApiError(404, 'Object not found')
  }
  return error
}
