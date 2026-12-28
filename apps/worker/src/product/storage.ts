import { ApiError } from '@/server/api-error'
import { Readable } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { bindings } from './bindings'
import type { ObjectBucket, ObjectHead, ObjectListItem } from '../../../../packages/server/src/storage/object-store'
export type { ObjectBucket } from '../../../../packages/server/src/storage/object-store'

function path(bucket: ObjectBucket, key: string) {
  if (!key || key.split('/').some(part => !part || part === '..' || part === '.')) throw new Error('Invalid object key')
  return bucket + '/' + key
}
export async function writeObject(bucket: ObjectBucket, key: string, content: Buffer | Uint8Array | string) {
  await bindings.BYTES.put(path(bucket, key), content)
}
export async function writeObjectStream(bucket: ObjectBucket, key: string, stream: ReadableStream<Uint8Array>, _size: number) {
  await bindings.BYTES.put(path(bucket, key), stream)
}
export async function writeObjectFromFile(bucket: ObjectBucket, key: string, file: string) {
  await writeObject(bucket, key, await readFile(file))
}
export async function readObject(bucket: ObjectBucket, key: string): Promise<Readable> {
  const object = await bindings.BYTES.get(path(bucket, key))
  if (!object) throw new ApiError(404, 'Object not found')
  const reader = object.body.getReader()
  return Readable.from((async function* () {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) return
        yield chunk.value
      }
    } finally { await reader.cancel() }
  })())
}
export async function deleteObject(bucket: ObjectBucket, key: string) {
  await bindings.BYTES.delete(path(bucket, key))
}
export async function copyObject(bucket: ObjectBucket, oldKey: string, nextKey: string) {
  if (oldKey === nextKey) return
  const object = await bindings.BYTES.get(path(bucket, oldKey))
  if (!object) throw new ApiError(404, 'Object not found')
  await bindings.BYTES.put(path(bucket, nextKey), object.body)
}
export async function headObject(bucket: ObjectBucket, key: string): Promise<ObjectHead> {
  const object = await bindings.BYTES.head(path(bucket, key))
  if (!object) throw new ApiError(404, 'Object not found')
  return { contentLength: object.size, contentType: object.httpMetadata?.contentType ?? null }
}
export async function* listObjects(bucket: ObjectBucket): AsyncGenerator<ObjectListItem> {
  const prefix = bucket + '/'
  let cursor: string | undefined
  do {
    const page = await bindings.BYTES.list({ prefix, cursor })
    for (const object of page.objects) yield { key: object.key.slice(prefix.length), lastModified: object.uploaded }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}
export async function readObjectPrefix(bucket: ObjectBucket, key: string, bytes: number) {
  const object = await bindings.BYTES.get(path(bucket, key), { range: { offset: 0, length: bytes } })
  if (!object) throw new ApiError(404, 'Object not found')
  return Buffer.from(await object.arrayBuffer())
}
export const pathForObjectKey = (bucket: ObjectBucket, key: string) => '/tmp/' + path(bucket, key)
