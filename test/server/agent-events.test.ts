import { describe, expect, it, vi } from 'vitest'

import { agentNoteEventListenerCount } from '@/db/agent-events'
import { publishAgentNoteEvent, subscribeAgentNoteEvents } from '@/server/agents/events'
import { createAgentNoteEventStream } from '@/server/agents/sse'

describe('agent note events', () => {
  it('isolates failing listeners during publish', () => {
    const noteId = 'note_poison_listener'
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const healthy = vi.fn()
    const unsubscribeBad = subscribeAgentNoteEvents(noteId, () => {
      throw new Error('closed stream')
    })
    const unsubscribeHealthy = subscribeAgentNoteEvents(noteId, healthy)

    try {
      expect(() =>
        publishAgentNoteEvent({
          noteId,
          type: 'text.settled',
          workspaceId: 'workspace_1',
        }),
      ).not.toThrow()

      expect(healthy).toHaveBeenCalledTimes(1)
      expect(agentNoteEventListenerCount(noteId)).toBe(1)
      expect(consoleError).toHaveBeenCalledWith(
        '[agent-events] listener failed',
        expect.objectContaining({
          noteId,
          type: 'text.settled',
        }),
      )
    } finally {
      unsubscribeBad()
      unsubscribeHealthy()
      consoleError.mockRestore()
    }

    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('does not let stale unsubscribers remove newer listeners', () => {
    const noteId = 'note_stale_unsubscribe'
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const unsubscribeBad = subscribeAgentNoteEvents(noteId, () => {
      throw new Error('closed stream')
    })
    const healthy = vi.fn()

    try {
      publishAgentNoteEvent({
        noteId,
        type: 'text.settled',
        workspaceId: 'workspace_1',
      })
      const unsubscribeHealthy = subscribeAgentNoteEvents(noteId, healthy)

      unsubscribeBad()
      publishAgentNoteEvent({
        noteId,
        type: 'comments.changed',
        workspaceId: 'workspace_1',
      })

      expect(healthy).toHaveBeenCalledTimes(1)
      unsubscribeHealthy()
    } finally {
      consoleError.mockRestore()
    }

    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('unsubscribes when the stream is cancelled', async () => {
    const noteId = 'note_cancel_stream'
    const request = new Request('https://classy.test/api/agent/notes/note_cancel_stream/events/stream')
    const stream = createAgentNoteEventStream(noteId, request, async () => {})
    const reader = stream.getReader()

    expect(agentNoteEventListenerCount(noteId)).toBe(1)
    await expect(reader.read()).resolves.toMatchObject({ done: false })
    await reader.cancel()

    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('closes the stream when a connection loses access', async () => {
    const noteId = 'revoked'
    const stream = createAgentNoteEventStream(noteId, new Request('https://classy.test'), async () => {
      throw new Error('Revoked')
    })
    const reader = stream.getReader()
    await reader.read()
    publishAgentNoteEvent({ noteId, workspaceId: 'workspace', type: 'comments.changed', data: {} })
    expect((await reader.read()).done).toBe(true)
    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('streams published events to readers', async () => {
    const noteId = 'note_stream_event'
    const request = new Request('https://classy.test/api/agent/notes/note_stream_event/events/stream')
    const stream = createAgentNoteEventStream(noteId, request, async () => {})
    const reader = stream.getReader()
    const decoder = new TextDecoder()

    await reader.read()
    publishAgentNoteEvent({
      data: { revision: 2 },
      noteId,
      type: 'text.settled',
      workspaceId: 'workspace_1',
    })
    const chunk = await reader.read()

    expect(decoder.decode(chunk.value)).toContain('event: text.settled')
    expect(decoder.decode(chunk.value)).toContain('"revision":2')
    await reader.cancel()
    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('unsubscribes when the request aborts before cancel', async () => {
    const noteId = 'note_abort_stream'
    const controller = new AbortController()
    const request = new Request('https://classy.test/api/agent/notes/note_abort_stream/events/stream', {
      signal: controller.signal,
    })
    const stream = createAgentNoteEventStream(noteId, request, async () => {})
    const reader = stream.getReader()

    expect(agentNoteEventListenerCount(noteId)).toBe(1)
    await expect(reader.read()).resolves.toMatchObject({ done: false })
    controller.abort()
    await expect(reader.cancel()).resolves.toBeUndefined()

    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  })

  it('does not subscribe when the request is already aborted', async () => {
    const noteId = 'note_pre_aborted_stream'
    const controller = new AbortController()
    controller.abort()
    const request = new Request('https://classy.test/api/agent/notes/note_pre_aborted_stream/events/stream', {
      signal: controller.signal,
    })
    const stream = createAgentNoteEventStream(noteId, request, async () => {})
    const reader = stream.getReader()

    expect(agentNoteEventListenerCount(noteId)).toBe(0)
    await expect(reader.read()).resolves.toEqual({ done: true, value: undefined })
  })
})

it.each(['query', 'header', 'both', 'none'])('orders replay before live updates for cursor in %s', async mode => {
  const noteId = 'replay-' + mode
  const publish = () => publishAgentNoteEvent({ noteId, type: 'comments.changed', workspaceId: 'w' })
  const first = publish()
  const second = publish()
  const latest = publish()
  const url = new URL('https://classy.test/stream')
  if (mode === 'query' || mode === 'both') url.searchParams.set('after', first.id)
  const headers = new Headers()
  if (mode === 'header' || mode === 'both') headers.set('Last-Event-ID', second.id)
  const stream = createAgentNoteEventStream(noteId, new Request(url, { headers }), async () => {})
  const reader = stream.getReader()
  const live = publish()
  const read = async () => new TextDecoder().decode((await reader.read()).value)
  try {
    expect(await read()).toContain(': connected')
    if (mode === 'query') expect(await read()).toContain('id: ' + second.id + '\n')
    if (mode !== 'none') expect(await read()).toContain('id: ' + latest.id + '\n')
    expect(await read()).toContain('id: ' + live.id + '\n')
  } finally {
    await reader.cancel()
  }
})

it('signals that an expired cursor requires a new snapshot', async () => {
  const request = new Request('https://classy.test/stream?after=unknown')
  const reader = createAgentNoteEventStream('stale-event-cursor', request, async () => {}).getReader()
  try {
    await reader.read()
    publishAgentNoteEvent({ noteId: 'stale-event-cursor', type: 'text.settled', workspaceId: 'w' })
    const chunk = new TextDecoder().decode((await reader.read()).value)
    expect(chunk).toContain('event: reset')
  } finally {
    await reader.cancel()
  }
})

it('disconnects a stalled reader before its backlog outgrows replay', async () => {
  const noteId = 'stalled-reader'
  const reader = createAgentNoteEventStream(noteId, new Request('https://classy.test/stream'), async () => {}).getReader()
  await reader.read()
  try {
    for (let i = 0; i < 505; i++) publishAgentNoteEvent({ noteId, type: 'comments.changed', workspaceId: 'w' })
    expect(agentNoteEventListenerCount(noteId)).toBe(0)
  } finally {
    await reader.cancel()
  }
})

it('does not write to a cancelled reader after rechecking access', async () => {
  const noteId = 'cancel-during-reauth'
  let resume!: () => void
  const check = new Promise<void>(resolve => { resume = resolve })
  const reader = createAgentNoteEventStream(noteId, new Request('https://classy.test/stream'), () => check).getReader()
  await reader.read()
  publishAgentNoteEvent({ noteId, type: 'text.settled', workspaceId: 'w' })
  await reader.cancel()
  resume()
  expect(await reader.read()).toEqual({ value: undefined, done: true })
  expect(agentNoteEventListenerCount(noteId)).toBe(0)
})
