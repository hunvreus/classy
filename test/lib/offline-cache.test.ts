// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { cached, cacheOpenedNote, forgetDenied, refreshMedia, remember } from '@/lib/offline/cache'
import { noteImages } from '@/lib/offline/images'
import type { Note } from '@/lib/workspace/types'

const session = '/api/navigation/session'
const path = '/api/workspaces/space/notes/'
const media = '/api/workspaces/space/files/shared/content'
const stores = new Map<string, Map<string, Response>>()
const url = (key: Request | string) => typeof key === 'string' ? key : new URL(key.url).pathname

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('caches', {
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const entries = stores.get(name) ?? new Map<string, Response>()
      stores.set(name, entries)
      return {
        put: async (key: Request | string, value: Response) => entries.set(url(key), value),
        match: async (key: Request | string) => entries.get(url(key))?.clone(),
        delete: async (key: Request | string) => entries.delete(url(key)),
        keys: async () => Array.from(entries.keys(), key => new Request(new URL(key, location.origin))),
      }
    },
  })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ outbound: [] })))
  await remember(session, { user: { id: 'alice' } }, null)
  await remember('/api/workspaces/space', { workspace: { handle: 'demo' } }, 'alice')
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  stores.clear()
})

async function openNote(id: string, locked = false) {
  const note: Note = {
    id, workspaceId: 'space', content: id, name: id, favorite: false, locked: false,
    parentFolderId: null, deletedAt: null, deletedBy: null, createdAt: '', updatedAt: '',
    permissions: {
      canComment: true, canCreateChildren: true, canDelete: true, canDuplicate: true,
      canEditContent: true, canFavorite: true, canLock: true, canMove: true, canRename: true, canShare: true,
    },
  }
  await cacheOpenedNote(note, locked ? {
    locked: true, room: id, initialContent: id, initialState: '', endpoint: '',
  } : {
    locked: false, room: id, token: 'secret', initialContent: id, initialState: '',
    user: { id: 'alice', kind: 'user', email: null, name: null, handle: null, image: null },
    expiresAt: '', endpoint: '',
  }, 'alice')
}

it('evicts the least recently opened notes but retains unsynced drafts', async () => {
  await openNote('pending')
  localStorage.setItem('classy-draft-alice:pending', 'unsynced')
  for (let i = 0; i < 20; i++) await openNote(String(i))
  await openNote('0')
  await openNote('new')
  expect(await cached('/api/navigation/default')).toEqual({ href: '/demo/notes/new' })
  expect(await cached(path + 'pending')).toBeTruthy()
  expect(await cached(path + '0')).toBeTruthy()
  expect(await cached(path + '1')).toBeUndefined()
  expect(stores.get('classy-data-alice')?.has('/api/collab/1/session')).toBe(false)
  expect(await cached('/api/collab/new/session')).toMatchObject({ token: '', offline: true })
})

it('drops shared media after its last referencing note loses access', async () => {
  vi.stubGlobal('fetch', async (url: string) => url === media
    ? new Response('image')
    : Response.json({ outbound: [{ target: { type: 'file', id: 'shared' } }] }))
  await openNote('first')
  await openNote('second')
  await forgetDenied(path + 'first', 403)
  expect(await cached(path + 'first')).toBeUndefined()
  expect(stores.get('classy-active-media')?.has(media)).toBe(true)
  expect(stores.get('classy-active-media')?.get(media)?.headers.get('X-Classy-Notes')).toBe('second')
  await forgetDenied(path + 'second', 404)
  expect(stores.get('classy-active-media')?.has(media)).toBe(false)
})

it('does not expose notes to a new account or accept late writes from the old one', async () => {
  await openNote('private')
  await remember(session, { user: { id: 'bob' } }, 'alice')
  await openNote('late')
  expect(await cached(path + 'private')).toBeUndefined()
  expect(await cached(path + 'late')).toBeUndefined()
  expect(stores.has('classy-data-alice')).toBe(false)
})

it('uses the existing offline session at startup and clears it on sign-out or denial', async () => {
  const start = '/api/navigation/start'
  await openNote('private')
  expect(await cached(start)).toEqual({ user: { id: 'alice' } })
  await remember(start, { methods: { email: true, google: false, github: false } }, 'alice')
  expect(stores.has('classy-data-alice')).toBe(false)
  await remember(start, { user: { id: 'alice' } }, null)
  await openNote('new')
  expect(await cached(session)).toEqual({ user: { id: 'alice' } })
  await forgetDenied(start, 403)
  expect(stores.has('classy-data-alice')).toBe(false)
})

it('keeps identical offline media in place and updates changed bytes', async () => {
  let image = 'first'
  vi.stubGlobal('fetch', async (url: string) => url === media
    ? new Response(image)
    : Response.json({ outbound: [{ target: { type: 'file', id: 'shared' } }] }))
  await openNote('first')
  const assets = stores.get('classy-active-media')
  const initial = assets?.get(media)
  expect(initial).toBeTruthy()
  const refresh = () => refreshMedia('alice', {id:'first', workspaceId:'space'})
  await refresh()
  expect(assets?.get(media)).toBe(initial)
  image = 'other'
  await refresh()
  expect(await assets?.get(media)?.clone().text()).toBe('other')
})

it('drops an offline read that finishes after the account changes', async () => {
  await openNote('private')
  const result = cached(path + 'private')
  localStorage.setItem('classy-offline-account', 'bob')
  expect(await result).toBeUndefined()
})

it('does not cache a delayed locked note after an account switch', async () => {
  await remember(session, { user: { id: 'bob' } }, 'alice')
  await openNote('private', true)
  expect(await cached(path + 'private')).toBeUndefined()
})

it('recovers from a corrupt recent-notes index on the next successful visit', async () => {
  localStorage.setItem('classy-recent-alice', '{')
  await openNote('recovered')
  expect(await cached(path + 'recovered')).toMatchObject({ id: 'recovered' })
})

it('orders a live update after opening the note even if initial caching is slow', async () => {
  const opening = openNote('new')
  const update = remember('/offline/text/new', 'newer', 'alice')
  await Promise.all([opening, update])
  expect(await cached('/offline/text/new')).toBe('newer')
})

it('retains cached bytes on a temporary failure and evicts a denied file before the service worker takes control', async () => {
  let status = 200
  vi.stubGlobal('fetch', async (url: string) => url === media
    ? new Response('image', { status })
    : Response.json({ outbound: [{ target: { type: 'file', id: 'shared' } }] }))
  await openNote('first')
  await openNote('second')
  const refresh = () => refreshMedia('alice', { id: 'first', workspaceId: 'space' })
  const assets = stores.get('classy-active-media')
  status = 503
  await refresh()
  expect(assets?.has(media)).toBe(true)
  status = 403
  await refresh()
  expect(assets?.has(media)).toBe(false)
  expect(await cached(path + 'first')).toMatchObject({ id: 'first' })
})

it('drops revoked session data on a media request without discarding unsynced drafts', async () => {
  await openNote('pending')
  localStorage.setItem('classy-draft-alice:pending', 'unsynced')
  vi.stubGlobal('fetch', async (url: string) => url === media
    ? new Response(null, { status: 401 })
    : Response.json({ outbound: [{ target: { type: 'file', id: 'shared' } }] }))
  await refreshMedia('alice', { id: 'pending', workspaceId: 'space' })
  expect(stores.has('classy-data-alice')).toBe(false)
  expect(stores.has('classy-active-media')).toBe(false)
  expect(localStorage.getItem('classy-offline-account')).toBeNull()
  expect(localStorage.getItem('classy-draft-alice:pending')).toBe('unsynced')
})

const image = { id: 'shared', label: 'Picture.png', path: 'Picture.png', url: media, contentType: 'image/png', updatedAt: 'first' }

it('downloads an authorized image once per version for preview and offline storage', async () => {
  await openNote('first')
  let file = image
  const download = vi.fn(async () => new Response(file.updatedAt, { headers: { 'Content-Type': 'image/png' } }))
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url === media) {
      expect(init.headers).toMatchObject({ 'X-Classy-Account': 'alice' })
      return download()
    }
    return Promise.resolve(Response.json({ outbound: [{ target: { type: 'file', id: 'shared' } }] }))
  })
  const images = noteImages('alice', 'space', () => [file])
  const refresh = () => refreshMedia('alice', { id: 'first', workspaceId: 'space' }, false, images)
  const read = () => stores.get('classy-active-media')?.get(media)?.clone().text()
  const [preview] = await Promise.all([images.preview(file), refresh()])
  expect(await preview?.text()).toBe('first')
  expect(await read()).toBe('first')
  expect(await images.preview(file)).toBe(preview)
  expect(download).toHaveBeenCalledTimes(1)
  file = { ...file, updatedAt: 'updated' }
  await refresh()
  expect(await (await images.preview(file))?.text()).toBe('updated')
  expect(await read()).toBe('updated')
  expect(download).toHaveBeenCalledTimes(2)
  download.mockResolvedValueOnce(new Response(null, { status: 403 }))
  const reopened = noteImages('alice', 'space', () => [file])
  await refreshMedia('alice', { id: 'first', workspaceId: 'space' }, false, reopened)
  expect(await read()).toBeUndefined()
  expect(download).toHaveBeenCalledTimes(3)
})

it('keeps external images, active content and other accounts out of shared image downloads', async () => {
  const images = noteImages('alice', 'space', () => [image])
  expect(images.preview({ ...image, url: 'https://outside.invalid/logo.png' })).toBeUndefined()
  expect(images.preview({ ...image, contentType: 'image/svg+xml' })).toBeUndefined()
  expect(images.preview({ ...image, url: '/api/workspaces/other/files/shared/content' })).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValueOnce(new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }))
  await expect(images.preview(image)).rejects.toThrow('Unexpected image type')
  vi.mocked(fetch).mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/png' } }))
  const pending = images.preview(image)
  localStorage.setItem('classy-offline-account', 'bob')
  await expect(pending).rejects.toThrow('Account changed')
  await expect(images.preview(image)).rejects.toThrow('Account changed')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('lets the service worker serve a cached image offline without a conditional request', async () => {
  await openNote('first')
  const cache = await caches.open('classy-active-media')
  const saved = new Response('saved', { headers: { ETag: '"first"', 'Content-Type': 'image/png' } })
  await cache.put(media, saved.clone())
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    vi.mocked(fetch).mockResolvedValueOnce(saved)
    const blob = await noteImages('alice', 'space', () => [image]).preview(image)
    expect(await blob?.text()).toBe('saved')
    expect(fetch).toHaveBeenLastCalledWith(media, expect.objectContaining({
      headers: { 'X-Classy-Account': 'alice' },
    }))
  } finally {
    online.mockRestore()
  }
})

it('uses offline bytes for a matching revalidation only and never masks a denial', async () => {
  await openNote('first')
  const cache = await caches.open('classy-active-media')
  const etag = '"version-one"'
  await cache.put(media, new Response('saved', { headers: { ETag: etag, 'Content-Type': 'image/png' } }))
  const preview = () => noteImages('alice', 'space', () => [image]).preview(image)
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: etag } }))
  expect(await (await preview())?.text()).toBe('saved')
  expect(fetch).toHaveBeenCalledWith(media, expect.objectContaining({
    headers: { 'If-None-Match': etag, 'X-Classy-Account': 'alice' },
  }))
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: '"other"' } }))
  await expect(preview()).rejects.toThrow('Image unavailable')
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
  await expect(preview()).rejects.toThrow('Image unavailable')
  expect(await cache.match(media)).toBeUndefined()
})
