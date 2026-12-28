import { describe, expect, it } from 'vitest'

import {
  clearClassyLocalStorage,
  loadStoredBool,
  saveStoredBool,
} from '@/lib/browser-storage'

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()

  get length() {
    return this.values.size
  }

  clear() {
    this.values.clear()
  }

  getItem(key: string) {
    return this.values.get(key) ?? null
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null
  }

  removeItem(key: string) {
    this.values.delete(key)
  }

  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

describe('browser storage helpers', () => {
  it('round-trips boolean preferences', () => {
    const storage = new MemoryStorage()

    saveStoredBool('classy-sidebar:workspace-left', false, storage)

    expect(loadStoredBool('classy-sidebar:workspace-left', true, storage)).toBe(false)
  })

  it('uses the fallback for missing or invalid values', () => {
    const storage = new MemoryStorage()
    storage.setItem('classy-sidebar:workspace-left', 'collapsed')

    expect(loadStoredBool('classy-sidebar:workspace-left', true, storage)).toBe(true)
    expect(loadStoredBool('classy-sidebar:workspace-right', false, storage)).toBe(false)
  })

  it('clears only Classy-owned keys', () => {
    const storage = new MemoryStorage()
    storage.setItem('classy-sidebar:workspace-left', 'false')
    storage.setItem('other-sidebar', 'false')

    clearClassyLocalStorage(storage)

    expect(storage.getItem('classy-sidebar:workspace-left')).toBeNull()
    expect(storage.getItem('other-sidebar')).toBe('false')
  })
})
