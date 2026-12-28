import { afterEach, expect, it, vi } from 'vitest'
import { currentPresence, nextPresenceUpdate } from '@/server/agents/selection'

const initial = {
  status: 'completed',
  selection: { anchor: 6, head: 13 },
  updatedAt: new Date(0).toISOString(),
  expiresAt: new Date(60_000).toISOString(),
}

afterEach(() => { vi.useRealTimers() })

it('collapses the latest completed selection without extending its expiry', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1499)
  expect(currentPresence(initial)).toBe(initial)
  expect(nextPresenceUpdate(initial)).toBe(1500)
  vi.setSystemTime(1500)
  const caret = currentPresence(initial)
  expect(caret).toEqual({ ...initial, selection: { anchor: 13, head: 13 } })
  expect(nextPresenceUpdate(caret)).toBe(60_000)
  const newer = { ...initial, updatedAt: new Date(1200).toISOString(), selection: { anchor: 12, head: 2 } }
  expect(currentPresence(newer)).toBe(newer)
  expect(nextPresenceUpdate(newer)).toBe(2700)
  vi.setSystemTime(2700)
  expect(currentPresence(newer).selection).toEqual({ anchor: 2, head: 2 })
})

it('leaves active work and empty selections alone', () => {
  for (const value of [{ ...initial, status: 'reading' }, { ...initial, selection: null }]) {
    expect(currentPresence(value)).toBe(value)
    expect(nextPresenceUpdate(value)).toBe(60_000)
  }
})
