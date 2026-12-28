import { describe, expect, it } from 'vitest'

import {
  loadLastAppPath,
  replaceLastAppPathWorkspaceHandle,
  saveLastAppPath,
  workspaceRoute,
} from '@/lib/app-navigation'

describe('app navigation memory', () => {
  it('stores and loads concrete app paths', () => {
    const storage = new MemoryStorage()

    saveLastAppPath('/hunvreus/notes/note_1', storage)

    expect(loadLastAppPath(storage)).toBe('/hunvreus/notes/note_1')
  })

  it('remembers workspaces with a settings prefix while excluding the Settings route', () => {
    const storage = new MemoryStorage()
    const href = '/settings-team/notes/plan?tab=comments#discussion'
    saveLastAppPath(href, storage)
    expect(loadLastAppPath(storage)).toBe(href)
    expect(workspaceRoute(href)?.params.workspaceHandle).toBe('settings-team')
  })

  it('rejects settings and absolute-like paths when saving or reading a return destination', () => {
    for (const href of ['/settings', '/settings?tab=account', '/settings#profile', '/settings/account', '//other.test', '/\\other.test', '/\t/other.test']) {
      const storage = new MemoryStorage()
      saveLastAppPath(href, storage)
      expect(storage.length).toBe(0)
      storage.setItem('classy-last-app-path', href)
      expect(loadLastAppPath(storage)).toBeNull()
    }
  })

  it('rewrites the saved workspace handle after a workspace rename', () => {
    const storage = new MemoryStorage()
    saveLastAppPath('/something/notes/note_1?tab=comments#thread', storage)

    replaceLastAppPathWorkspaceHandle('something', 'classy', storage)

    expect(loadLastAppPath(storage)).toBe('/classy/notes/note_1?tab=comments#thread')
  })

  it('leaves unrelated saved app paths alone when rewriting workspace handles', () => {
    const storage = new MemoryStorage()
    saveLastAppPath('/other/notes/note_1', storage)

    replaceLastAppPathWorkspaceHandle('something', 'classy', storage)

    expect(loadLastAppPath(storage)).toBe('/other/notes/note_1')
  })
})

it('parses known workspace paths and skips malformed or unrelated destinations', () => {
  expect(workspaceRoute('/demo')).toEqual({ to: '/$workspaceHandle', params: { workspaceHandle: 'demo' } })
  expect(workspaceRoute('/demo/trash#item')).toEqual({ to: '/$workspaceHandle/trash', params: { workspaceHandle: 'demo' } })
  expect(workspaceRoute('/demo/files/new%20file')?.params).toEqual({ workspaceHandle: 'demo', fileId: 'new file' })
  for (const path of ['/', '//other', '/settings/account', '/demo/notes/', '/demo/files/%', '/demo/trash/a', '/demo/notes/a/b']) {
    expect(workspaceRoute(path)).toBeNull()
  }
})

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>()

  get length() {
    return this.items.size
  }

  clear() {
    this.items.clear()
  }

  getItem(key: string) {
    return this.items.get(key) ?? null
  }

  key(index: number) {
    return Array.from(this.items.keys())[index] ?? null
  }

  removeItem(key: string) {
    this.items.delete(key)
  }

  setItem(key: string, value: string) {
    this.items.set(key, value)
  }
}
