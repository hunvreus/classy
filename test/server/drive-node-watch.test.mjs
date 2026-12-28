import { once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocket } from 'ws'
import { expect, it, vi } from 'vitest'
import { syncWatch } from '../../apps/server/src/sync-watch'
import { subscribeWorkspaceEvents } from '@/server/workspace/events'
import { watchCursors } from '@/server/drive/watch'

vi.mock('@/server/workspace/events', () => ({ subscribeWorkspaceEvents: vi.fn() }))
vi.mock('@/server/drive/watch', () => ({
  affectsDrive: () => true,
  openWatch: async id => ({ device: { id }, workspace: 'w', cursor: '0' }),
  watchCursors: vi.fn(),
}))

it('batches Node watches per workspace and disconnects only revoked devices', async () => {
  const unsubscribe = vi.fn()
  subscribeWorkspaceEvents.mockReturnValue(unsubscribe)
  const watch = syncWatch()
  const server = createServer().on('upgrade', watch.upgrade)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const clients = ['allowed', 'revoked'].map(authorization =>
    new WebSocket('ws://127.0.0.1:' + server.address().port, { headers: { authorization } }))
  try {
    await Promise.all(clients.map(client => once(client, 'message')))
    expect(subscribeWorkspaceEvents).toHaveBeenCalledTimes(1)
    const notify = subscribeWorkspaceEvents.mock.calls[0][1]
    watchCursors.mockResolvedValue(new Map([['allowed', '1']]))
    const message = once(clients[0], 'message')
    const closed = once(clients[1], 'close')
    for (let i = 0; i < 10; i++) notify({ type: 'entries.invalidate' })
    expect(String((await message)[0])).toBe('sync')
    expect((await closed)[0]).toBe(1008)
    expect(watchCursors).toHaveBeenCalledTimes(1)
    expect(watchCursors.mock.calls[0][1]).toHaveLength(2)
    expect(unsubscribe).not.toHaveBeenCalled()
    clients[0].close()
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1))
  } finally {
    for (const client of clients) client.terminate()
    watch.close()
    server.close()
  }
})
