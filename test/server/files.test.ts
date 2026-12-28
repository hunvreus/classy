import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { pathForStorageKey } from '@/server/files/storage'
import { workspaceHrefCandidates } from '@classy/contracts/workspace-links'
import { validateAttachment } from '@/server/files/validation'
import { moveFileObject } from '@/server/files/objects'
import { deleteObject, readObject, writeObject, writeObjectStream } from '@/server/storage/object-store'

async function releaseObjects(keys: string[]) {
  for (const key of keys) await deleteObject('uploads', key)
}

const cleanupKeys = new Set<string>()

afterEach(async () => {
  await Promise.all(
    [...cleanupKeys].map((key) =>
      rm(pathForStorageKey(key.split('/')[0]), { recursive: true, force: true }),
    ),
  )
  cleanupKeys.clear()
})

describe('file href resolution', () => {
  it('tries the note-relative path before the workspace-root path', () => {
    expect(workspaceHrefCandidates('Folder', 'assets/doc.pdf')).toEqual([
      'Folder/assets/doc.pdf',
      'assets/doc.pdf',
    ])
  })

  it('keeps explicit relative paths unchanged', () => {
    expect(workspaceHrefCandidates('Folder/Nested', '../assets/doc.pdf')).toEqual([
      'Folder/assets/doc.pdf',
    ])
  })

  it('rolls storage moves back when the protected operation fails', async () => {
    const prefix = `test-${crypto.randomUUID()}`
    const oldKey = `${prefix}/old/file.png`
    const nextKey = `${prefix}/new/file.png`
    cleanupKeys.add(oldKey)
    const error = new Error('db failed')

    await writeStorageFile(oldKey, 'bytes')

    await expect(
      moveFileObject(oldKey, nextKey, async () => {
        expect(await readStorageFile(oldKey)).toBe('bytes')
        expect(await readStorageFile(nextKey)).toBe('bytes')
        throw error
      }, releaseObjects),
    ).rejects.toThrow(error)

    await expect(readStorageFile(oldKey)).resolves.toBe('bytes')
    await expect(readStorageFile(nextKey)).rejects.toThrow()
  })

  it('keeps storage at the new key when the protected operation succeeds', async () => {
    const prefix = `test-${crypto.randomUUID()}`
    const oldKey = `${prefix}/old/file.png`
    const nextKey = `${prefix}/new/file.png`
    cleanupKeys.add(oldKey)

    await writeStorageFile(oldKey, 'bytes')

    await expect(
      moveFileObject(oldKey, nextKey, async () => 'ok', releaseObjects),
    ).resolves.toBe('ok')

    await expect(readStorageFile(oldKey)).rejects.toThrow()
    await expect(readStorageFile(nextKey)).resolves.toBe('bytes')
  })

  it('rejects missing local storage objects before returning a stream', async () => {

    await expect(readObject('uploads', `missing-${crypto.randomUUID()}/file.png`)).rejects.toMatchObject({
      message: 'Object not found',
      status: 404,
    })
  })

  it('reads existing local storage objects through the object-store boundary', async () => {
    const key = `test-${crypto.randomUUID()}/file.txt`
    cleanupKeys.add(key)

    await writeObject('uploads', key, 'bytes')
    const stream = await readObject('uploads', key)

    await expect(readStreamText(stream)).resolves.toBe('bytes')
  })

  it('rejects oversized and incomplete attachment streams', async () => {
    for (const size of [2, 4]) {
      const key = `test-${crypto.randomUUID()}/file.txt`
      cleanupKeys.add(key)
      await expect(writeObjectStream('uploads', key, new Response('abc').body!, size)).rejects.toThrow(
        size === 2 ? 'Attachment exceeded declared size' : 'Incomplete attachment',
      )
    }
  })

  it('validates image size and signature before publication', () => {
    const type = { category: 'images', mimeType: 'image/png' } as const
    expect(() => validateAttachment(Buffer.from([137,80,78,71,13,10,26,10]), type)).not.toThrow()
    expect(() => validateAttachment(Buffer.alloc(21 * 1024 * 1024), type)).toThrow('File is too large')
    expect(() => validateAttachment(Buffer.from('not a png'), type)).toThrow('Invalid PNG file')
  })
})

async function writeStorageFile(key: string, content: string) {
  const path = pathForStorageKey(key)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function readStorageFile(key: string) {
  return readFile(pathForStorageKey(key), 'utf8')
}

async function readStreamText(stream: NodeJS.ReadableStream) {
  const chunks: Array<Buffer> = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}
