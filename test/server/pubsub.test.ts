import { expect, it, vi } from 'vitest'
import { createEvents } from '@/db/events'

it('delivers events only to active subscribers of the matching key', () => {
  const bus = createEvents<string>({ channel: 'test', getKey: key => key, parse: () => null })
  const listener = vi.fn()
  const unsubscribe = bus.subscribe('one', listener)
  bus.publish('two')
  bus.publish('one')
  unsubscribe()
  bus.publish('one')
  expect(listener.mock.calls).toEqual([['one']])
})
