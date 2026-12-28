import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'

import { db } from '@/db'
import { files } from '@/db/app-schema'
import { user } from '@/db/auth-schema'
import { updateProfileForUser } from '@/server/profile/service'
import { cleanupFiles } from '@/server/files/cleanup'
import { pathForStorageKey } from '@/server/files/storage'
import {
  id,
  insertFile,
  insertUser,
  insertWorkspace,
} from './helpers'
import { describeDb, setupDbTests } from './permissions-helpers'

const cleanupPrefixes = new Set<string>()

describeDb('file cleanup database integration', () => {
  setupDbTests()

  it('uses storage isolated from local development data', () => {
    expect(pathForStorageKey('avatars')).not.toBe(join(process.cwd(), '.data', 'workspaces', 'avatars'))
  })

  afterEach(async () => {
    await Promise.all(
      [...cleanupPrefixes].map((prefix) =>
        rm(pathForStorageKey(prefix), { recursive: true, force: true }),
      ),
    )
    cleanupPrefixes.clear()
  })

  it('deletes stale transient file rows and matching storage files', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('cleanup-stale') })
    cleanupPrefixes.add(workspace.id)
    const stale = await insertFile(workspace.id, {
      name: 'stale.png',
      path: 'stale.png',
      state: 'failed',
      storageKey: `${workspace.id}/stale.png`,
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    const active = await insertFile(workspace.id, {
      name: 'active.png',
      path: 'active.png',
      state: 'ready',
      storageKey: `${workspace.id}/active.png`,
    })
    await writeStorageFile(stale.storageKey, 'stale')
    await writeStorageFile(active.storageKey, 'active')

    const result = await cleanupFiles({ failedOlderThanMs: 0 })
    expect(result.lockAcquired).toBe(true)
    expect(result.staleRowsDeleted).toBeGreaterThanOrEqual(1)

    await expect(db.query.files.findFirst({ where: eq(files.id, stale.id) })).resolves.toBeUndefined()
    await expect(db.query.files.findFirst({ where: eq(files.id, active.id) })).resolves.toMatchObject({ id: active.id })
    await expect(readStorageFile(stale.storageKey)).rejects.toThrow()
    await expect(readStorageFile(active.storageKey)).resolves.toBe('active')
  })

  it('deletes old orphaned local storage files', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    const workspace = await insertWorkspace(owner.id, { handle: id('cleanup-orphan') })
    cleanupPrefixes.add(workspace.id)
    const known = await insertFile(workspace.id, {
      name: 'known.png',
      path: 'known.png',
      storageKey: `${workspace.id}/known.png`,
    })
    const orphanKey = `${workspace.id}/orphan.png`
    await writeStorageFile(known.storageKey, 'known')
    await writeStorageFile(orphanKey, 'orphan')
    await makeStorageFileOld(orphanKey)

    const result = await cleanupFiles({ orphanOlderThanMs: 0 })
    expect(result.lockAcquired).toBe(true)
    expect(result.orphanFilesDeleted).toBeGreaterThanOrEqual(1)

    await expect(readStorageFile(known.storageKey)).resolves.toBe('known')
    await expect(readStorageFile(orphanKey)).rejects.toThrow()
  })

  it('keeps an existing avatar while another profile still references it', async () => {
    const first = await insertUser()
    const name = first.id + '-picture.png'
    const image = '/api/avatars/' + name
    const second = await insertUser({ image })
    await db.update(user).set({ image }).where(eq(user.id, first.id))
    cleanupPrefixes.add('avatars')
    const key = 'avatars/' + name
    await writeStorageFile(key, 'picture')
    await updateProfileForUser(second.id, { name: 'Other', image: null })
    await expect(readStorageFile(key)).resolves.toBe('picture')
    await updateProfileForUser(first.id, { name: 'Owner', image: null })
    await expect(readStorageFile(key)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps avatar objects referenced by users during orphan cleanup', async () => {
    const owner = await insertUser({ email: `${id('owner')}@example.com` })
    cleanupPrefixes.add('avatars')
    const avatarKey = `avatars/${owner.id}-avatar.png`
    await db.update(user).set({ image: `/api/avatars/${owner.id}-avatar.png` }).where(eq(user.id, owner.id))
    await writeStorageFile(avatarKey, 'avatar')
    await makeStorageFileOld(avatarKey)

    const result = await cleanupFiles({ orphanOlderThanMs: 0 })
    expect(result.lockAcquired).toBe(true)

    await expect(readStorageFile(avatarKey)).resolves.toBe('avatar')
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

async function makeStorageFileOld(key: string) {
  const old = new Date(Date.now() - 60_000)
  await utimes(pathForStorageKey(key), old, old)
}
