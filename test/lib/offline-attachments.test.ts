import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveAttachments, stageAttachment } from '@/lib/offline/attachments'

const send = vi.fn<typeof fetch>()
const owner = 'writer'
const note = 'note'
const file = new File(['photo'], 'photo.png', { type: 'image/png' })
const stage = async () => (await stageAttachment('workspace', note, file, { syntax: 'markdown', path: 'relative' })).marker
const recover = (marker: string) => resolveAttachments(owner, note, marker)
const reserved = (id: string) => Response.json({ id, name: file.name, href: id + '.png', path: id + '.png', mimeType: file.type })
const missing = () => Response.json({ error: 'File not found' }, { status: 404 })

beforeEach(() => {
  const entries = new Map<string, Response>()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('localStorage', { getItem: () => owner })
  vi.stubGlobal('caches', {
    open: async () => ({
      put: async (key: string, value: Response) => entries.set(key, value),
      match: async (key: string) => entries.get(key)?.clone(),
    }),
  })
  vi.stubGlobal('fetch', send)
})

afterEach(() => {
  vi.unstubAllGlobals()
  send.mockReset()
})

it('renews an expired reservation and reuses the new link across retries', async () => {
  const marker = await stage()
  send.mockResolvedValueOnce(reserved('expired')).mockResolvedValueOnce(missing())
    .mockRejectedValueOnce(new TypeError('Disconnected'))
  await expect(recover(marker)).rejects.toThrow()
  send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing())
    .mockResolvedValueOnce(reserved('replacement')).mockResolvedValueOnce(missing())
    .mockResolvedValueOnce(reserved('replacement'))
  const result = await recover(marker)
  expect(result.text).toContain('replacement.png')
  expect(send.mock.calls.filter(([url]) => String(url).endsWith('/reserve'))).toHaveLength(2)
  const body = send.mock.calls.at(-1)?.[1]?.body as FormData
  expect((body.get('file') as File).name).toBe(file.name)
  send.mockClear()
  expect(await recover(marker)).toEqual(result)
  expect(send).not.toHaveBeenCalled()
})

it('keeps the same reservation through a lost upload reply or a temporary permission denial', async () => {
  const marker = await stage()
  send.mockResolvedValueOnce(reserved('first')).mockResolvedValueOnce(missing())
    .mockRejectedValueOnce(new TypeError('Disconnected'))
  await expect(recover(marker)).rejects.toThrow()
  send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(Response.json({ error: 'Denied' }, { status: 403 }))
  await expect(recover(marker)).rejects.toThrow('Denied')
  send.mockResolvedValueOnce(new Response('photo'))
  expect((await recover(marker)).text).toContain('first.png')
  expect(send.mock.calls.filter(([url]) => String(url).endsWith('/reserve'))).toHaveLength(1)
})

it('publishes repeated references to one staged file once and keeps the link literal', async () => {
  const marker = await stage()
  send.mockResolvedValueOnce(reserved('same')).mockResolvedValueOnce(missing()).mockResolvedValueOnce(reserved('same'))
  const result = await recover(marker + '\n' + marker)
  const [first, second] = result.text.split('\n')
  expect(first).toContain('same.png')
  expect(second).toBe(first)
  expect(result.ids).toHaveLength(1)
  expect(send).toHaveBeenCalledTimes(3)
})
