import type { RouteSession } from '@classy/contracts/navigation'
import type { Note } from '@/lib/workspace/types'
import type { NoteRefs } from '@/lib/workspace/note-api'
import type { CollabSession } from '@/lib/collab/api'
import type { NoteImages } from './images'
import { cacheMedia, mediaCacheName, pruneMedia } from './media'
import { accountCleared, accountId, accountKey, draftKey, noteTextPath, recent, recentKey, withCacheLock } from './storage'

const sessionPath = '/api/navigation/session'
const startPath = '/api/navigation/start'
const metadata =
  /^\/api\/(?:navigation\/(?:session|default|(?:workspaces|landing)\/[^/?]+)|user|workspaces(?:\/[\w-]+(?:\/entries)?)?)$/
const cacheName = (owner: string) => 'classy-data-' + owner
const maxNotes = 20

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === accountKey && event.oldValue) window.location.reload()
  })
}

export function clearOffline(owner = accountId()) {
  return withCacheLock(async () => {
    if (owner !== accountId()) return
    if (owner) {
      localStorage.removeItem(accountKey)
      window.dispatchEvent(new Event(accountCleared))
      localStorage.removeItem(recentKey(owner))
    }
    if ('caches' in window) {
      await Promise.all([caches.delete(mediaCacheName), owner && caches.delete(cacheName(owner))])
    }
  })
}

function noteId(path: string) {
  return (
    path.match(/^\/api\/collab\/([\w-]+)\/session$/)?.[1] ??
    path.match(/^\/api\/workspaces\/[\w-]+\/notes\/([\w-]+)(?:\/refs)?$/)?.[1] ??
    path.match(/^\/offline\/text\/([\w-]+)$/)?.[1]
  )
}

export async function cached(path: string) {
  if (path === startPath) path = sessionPath
  const owner = accountId()
  if (!owner || !('caches' in window)) return
  const notes = recent(owner)
  if (!notes.length || !(metadata.test(path) || notes.includes(noteId(path) ?? ''))) return
  const cache = await caches.open(cacheName(owner))
  if (path === '/api/navigation/default' || path.startsWith('/api/navigation/landing/')) {
    const workspace = path.split('/')[4]
    const keys = (await cache.keys()).map((request) => new URL(request.url).pathname)
    for (const note of notes) {
      const key = keys.find((key) => key.endsWith('/notes/' + note))
      const id = key?.split('/')[3]
      if (!id || (workspace && workspace !== id)) continue
      const record = await cache.match('/api/workspaces/' + id)
      const data = (await record?.json()) as { workspace: { handle: string } } | undefined
      if (owner !== accountId()) return
      if (data?.workspace.handle && recent(owner).includes(note)) return { href: '/' + encodeURIComponent(data.workspace.handle) + '/notes/' + note }
    }
  }
  const value: unknown = await (await cache.match(path))?.json()
  const id = noteId(path)
  if (owner === accountId() && (!id || recent(owner).includes(id))) return value
}

function serialize(path: string, value: unknown) {
  if (path.startsWith('/api/collab/')) return JSON.stringify({ ...(value as object), token: '', offline: true })
  return JSON.stringify(value)
}

export async function remember(path: string, value: unknown, owner: string | null) {
  if (typeof window === 'undefined' || owner !== accountId()) return
  if (path === startPath) {
    path = sessionPath
    value = value && typeof value === 'object' && 'user' in value ? { user: value.user } : null
  }
  if (path === sessionPath) {
    const next = (value as RouteSession | null)?.user.id
    if (owner && owner !== next) await clearOffline(owner)
    if (!next || (next !== owner && accountId())) return
    if (next !== owner) localStorage.setItem(accountKey, next)
    owner = next
  }
  if (!owner || !('caches' in window)) return
  const write = async () => {
    if (!metadata.test(path) && !recent(owner).includes(noteId(path) ?? '')) return
    const cache = await caches.open(cacheName(owner))
    if (accountId() === owner) await cache.put(path, new Response(serialize(path, value)))
  }
  // The initial snapshot and the first live update share one cache entry.
  return path.startsWith('/offline/text/') ? withCacheLock(write) : write()
}

export async function forgetDenied(path: string, status: number) {
  const owner = accountId()
  if (!owner) return
  if (status === 401 || path === sessionPath || path === startPath) return clearOffline()
  if (metadata.test(path) && 'caches' in window) {
    const cache = await caches.open(cacheName(owner))
    await cache.delete(path)
    const workspace = path.match(/^\/api\/workspaces\/([\w-]+)/)?.[1]
    if (workspace)
      await withCacheLock(async () => {
        await Promise.all(['', '/entries'].map((suffix) => cache.delete('/api/workspaces/' + workspace + suffix)))
        const ids = (await cache.keys()).flatMap((key) => {
          const name = new URL(key.url).pathname
          const id = noteId(name)
          return id && name.startsWith('/api/workspaces/' + workspace + '/') ? [id] : []
        })
        if (owner === accountId()) await removeNotes(owner, ids)
      })
    return
  }
  const file = noteId(path)
  if (file)
    await withCacheLock(async () => {
      if (owner === accountId()) await removeNotes(owner, [file])
    })
}

async function removeNotes(owner: string, ids: string[]) {
  const rest = recent(owner).filter((id) => !ids.includes(id))
  localStorage.setItem(recentKey(owner), JSON.stringify(rest))
  const cache = await caches.open(cacheName(owner))
  for (const request of await cache.keys()) {
    const id = noteId(new URL(request.url).pathname)
    if (id && ids.includes(id)) await cache.delete(request)
  }
  if (owner !== accountId()) return
  await pruneMedia(rest)
}

export async function cacheOpenedNote(note: Note, session: CollabSession, owner: string, images?: NoteImages, text = session.initialContent) {
  if (owner !== accountId() || session.offline || (!session.locked && session.user.id !== owner) || !('caches' in window)) return
  const path = '/api/workspaces/' + note.workspaceId + '/notes/' + note.id
  const collab = '/api/collab/' + note.id + '/session'
  await withCacheLock(async () => {
    if (accountId() !== owner) return
    const cache = await caches.open(cacheName(owner))
    await cache.put(path, new Response(JSON.stringify(note)))
    await cache.put(collab, new Response(serialize(collab, session)))
    await cache.put(noteTextPath(note.id), new Response(JSON.stringify(text)))
    if (accountId() !== owner) return
    const notes = [note.id, ...recent(owner).filter((id) => id !== note.id)]
    localStorage.setItem(recentKey(owner), JSON.stringify(notes))
    const expired = notes.slice(maxNotes).filter((id) => !localStorage.getItem(draftKey(owner, id)))
    if (expired.length) await removeNotes(owner, expired)
  })
  await refreshMedia(owner, note, false, images)
}

// A slower reference read must never prune files from a newer save.
const mediaRefreshes = new Map<string, Promise<void>>()
export async function refreshMedia(owner: string, note: Pick<Note, 'workspaceId' | 'id'>, changesOnly = false, images?: NoteImages) {
  const key = owner + ':' + note.id
  const previous = mediaRefreshes.get(key)
  const next = (previous ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => updateMedia(owner, note, changesOnly, images))
  mediaRefreshes.set(key, next)
  try {
    await next
  } finally {
    if (mediaRefreshes.get(key) === next) mediaRefreshes.delete(key)
  }
}

async function updateMedia(owner: string, note: Pick<Note, 'workspaceId' | 'id'>, changesOnly: boolean, images?: NoteImages) {
  const active = () => accountId() === owner && recent(owner).includes(note.id)
  if (!active() || !navigator.onLine) return
  const workspace = '/api/workspaces/' + note.workspaceId
  const path = workspace + '/notes/' + note.id + '/refs'
  const response = await fetch(path, { headers: { 'X-Classy-Account': owner } })
  if (!active()) return
  if ([401, 403, 404].includes(response.status)) return forgetDenied(path, response.status)
  if (!response.ok) return
  const refs = (await response.json()) as NoteRefs
  if (changesOnly) {
    const previous = (await cached(path)) as NoteRefs | undefined
    if (JSON.stringify(previous?.outbound) === JSON.stringify(refs.outbound)) return
  }
  await remember(path, refs, owner)
  const urls = new Set(
    refs.outbound
      .filter((ref) => ref.target.type === 'file')
      .map((ref) => workspace + '/files/' + ref.target.id + '/content'),
  )

  if (await cacheMedia(owner, note.id, urls, images) === 'unauthorized') await clearOffline(owner)
}
