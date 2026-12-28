import { expect, it, vi } from 'vitest'
import { Topic } from '../../apps/worker/src/product/topic'
import { watchCursors } from '@/server/drive/watch'

vi.mock('@/server/drive/watch', () => ({
  affectsDrive: (type) => type === 'entries.invalidate',
  watchCursors: vi.fn(),
}))

it('responds to a peer close without sending reserved status codes', () => {
  const topic = new Topic({ getWebSockets: () => [] })
  const socket = { readyState: 2, close: vi.fn() }
  topic.webSocketClose(socket, 1006, '')
  expect(socket.close).not.toHaveBeenCalled()
  topic.webSocketClose(socket, 1005, '')
  expect(socket.close).toHaveBeenCalledExactlyOnceWith()
})

it('coalesces bursts, serializes notifications during a read and isolates a failed socket', async () => {
  const socket = (id) => {
    let state = { device: { id }, workspace: 'w', cursor: '0' }
    return {
      readyState: 1, send: vi.fn(), close: vi.fn(),
      deserializeAttachment: () => state,
      serializeAttachment: (next) => { state = next },
    }
  }
  const first = socket('a')
  const second = socket('b')
  first.send.mockImplementationOnce(() => { throw new Error('closed') })
  const tasks = []
  const topic = new Topic({
    getWebSockets: () => [first, second],
    waitUntil: (task) => tasks.push(task),
  })
  const publish = (type = 'entries.invalidate') => topic.fetch(new Request('https://topic/', {
    method: 'POST', body: JSON.stringify({ type }),
  }))
  await publish('comments.invalidate')
  expect(tasks).toHaveLength(0)
  vi.mocked(watchCursors).mockImplementationOnce(async () => {
    await publish()
    return new Map([['a', '1'], ['b', '1']])
  }).mockResolvedValueOnce(new Map([['b', '2']]))
  await Promise.all(Array.from({ length: 10 }, () => publish()))
  await Promise.all(tasks)
  expect(watchCursors).toHaveBeenCalledTimes(2)
  expect(second.send).toHaveBeenCalledTimes(2)
  expect(second.deserializeAttachment().cursor).toBe('2')
})

it('retains note events for polling and live delivery across separate Worker requests', async () => {
  const socket = { readyState: 1, deserializeAttachment: () => null, send: vi.fn() }
  const topic = new Topic({ getWebSockets: () => [socket] })
  const publish = id => topic.fetch(new Request('https://topic/agent', {
    method: 'POST', body: JSON.stringify({ id, noteId: 'n', type: 'comments.changed' }),
  }))
  await publish('a')
  await publish('b')
  const read = async after => (await topic.fetch(new Request('https://topic/agent?after=' + after))).json()
  expect(await read('a')).toMatchObject({ nextCursor: 'b', events: [{ id: 'b' }] })
  expect(await read('expired')).toMatchObject({ nextCursor: 'b', reset: true })
  expect(socket.send).toHaveBeenCalledTimes(2)
})
