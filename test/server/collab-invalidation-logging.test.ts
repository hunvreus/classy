import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyRefRewriteToActiveCollabDoc,
  checkpointCollabNotes,
  readActiveCollabDocContent,
} from '@/server/collab/invalidation'

describe('collab internal request logging', () => {
  const originalSecret = process.env.COLLAB_INTERNAL_SECRET
  const originalUrl = process.env.COLLAB_INTERNAL_URL

  beforeEach(() => {
    process.env.COLLAB_INTERNAL_SECRET = 'secret'
    process.env.COLLAB_INTERNAL_URL = 'http://collab.test'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalSecret === undefined) {
      delete process.env.COLLAB_INTERNAL_SECRET
    } else {
      process.env.COLLAB_INTERNAL_SECRET = originalSecret
    }
    if (originalUrl === undefined) {
      delete process.env.COLLAB_INTERNAL_URL
    } else {
      process.env.COLLAB_INTERNAL_URL = originalUrl
    }
  })

  it('keeps explicitly offline fixtures isolated even with a default secret in the environment', async () => {
    const send = vi.spyOn(globalThis, 'fetch')
    process.env.COLLAB_INTERNAL_URL = ''
    await checkpointCollabNotes('ws', ['note'])
    await expect(readActiveCollabDocContent('note')).resolves.toEqual({ status: 'inactive' })
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses to bypass a configured room service when the secret is absent', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const send = vi.spyOn(globalThis, 'fetch')
    delete process.env.COLLAB_INTERNAL_SECRET
    await expect(checkpointCollabNotes('ws', ['note'])).rejects.toMatchObject({ status: 503 })
    await expect(applyRefRewriteToActiveCollabDoc({
      actor: { kind: 'user', userId: 'user_1' }, noteId: 'note',
      replacements: [{ from: 0, newText: 'new', oldText: 'old', to: 3 }],
    })).rejects.toMatchObject({ status: 503 })
    expect(send).not.toHaveBeenCalled()
  })

  it('bounds internal requests and requires confirmation of every checkpoint batch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const send = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response('{}'))
    await expect(checkpointCollabNotes('ws', Array.from({ length: 1001 }, (_, i) => String(i))))
      .rejects.toMatchObject({ status: 503 })
    expect(send).toHaveBeenCalledTimes(2)
    for (const [, request] of send.mock.calls) expect(request?.signal).toBeInstanceOf(AbortSignal)
  })

  it('logs non-ok internal collab responses with operation and status', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 503 }))

    await expect(readActiveCollabDocContent('note_1')).resolves.toEqual({ status: 'inactive' })

    expect(consoleWarn).toHaveBeenCalledWith('[collab] internal request failed', {
      operation: 'state_read',
      status: 503,
    })
  })

  it('logs unavailable internal collab responses with operation and error', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = new Error('network down')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(error)

    await expect(applyRefRewriteToActiveCollabDoc({
      actor: { kind: 'user', userId: 'user_1' },
      noteId: 'note_1',
      replacements: [{ from: 0, newText: 'new', oldText: 'old', to: 3 }],
    })).rejects.toMatchObject({ status: 503 })

    expect(consoleWarn).toHaveBeenCalledWith('[collab] internal request failed', {
      error,
      operation: 'ref_rewrite',
      unavailable: true,
    })
  })

  it.each([[503, '{}'], [200, 'invalid'], [200, '{}']])('never infers an inactive room from an ambiguous response %s %s', async (status, body) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }))
    await expect(applyRefRewriteToActiveCollabDoc({
      actor: { kind: 'user', userId: 'user_1' },
      noteId: 'note_1',
      replacements: [{ from: 0, newText: 'new', oldText: 'old', to: 3 }],
    })).rejects.toMatchObject({ status: 503 })
  })
})
