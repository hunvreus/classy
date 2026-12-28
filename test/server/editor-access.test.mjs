import { afterEach, expect, it, vi } from 'vitest'
import { readRoomEditors } from '@/server/collab/access'
import { EditorAccess } from '../../apps/worker/src/product/editor-access'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
vi.mock('@/server/collab/access', () => ({ readRoomEditors: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('batches rooms only until the permission read starts and isolates a late check after revocation', async () => {
  vi.useFakeTimers()
  const access = new EditorAccess()
  const first = Promise.withResolvers()
  readRoomEditors.mockReturnValueOnce(first.promise).mockResolvedValueOnce([new Map()])
  const a = access.check('note', ['alice'])
  const b = access.check('other', ['bob'])
  await vi.runAllTimersAsync()
  expect(readRoomEditors).toHaveBeenCalledExactlyOnceWith([
    { noteId: 'note', userIds: ['alice'] }, { noteId: 'other', userIds: ['bob'] },
  ])
  const later = access.check('note', ['alice'])
  await vi.runAllTimersAsync()
  expect(await later).toEqual(new Map())
  const results = [new Map([['alice', 'workspace']]), new Map([['bob', 'elsewhere']])]
  first.resolve(results)
  expect(await Promise.all([a, b])).toEqual(results)
  expect(readRoomEditors).toHaveBeenCalledTimes(2)
})

it('bounds a burst and rejects only checks in a failed read', async () => {
  vi.useFakeTimers()
  const access = new EditorAccess()
  readRoomEditors.mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce([new Map()])
  const burst = Promise.allSettled(Array.from({ length: 65 }, (_, i) => access.check(String(i), ['alice'])))
  await vi.runAllTimersAsync()
  const results = await burst
  expect(readRoomEditors.mock.calls.map(([checks]) => checks.length)).toEqual([64, 1])
  expect(results.slice(0, 64).every(r => r.status === 'rejected' && r.reason.message === 'Unavailable')).toBe(true)
  expect(results[64]).toEqual({ status: 'fulfilled', value: new Map() })
})
