import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drainUploads, queueUpload } from '@/lib/offline/uploads'
import { pending } from '../pending'

const { warning, success } = vi.hoisted(() => ({ warning: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast: { warning, success } }))

const owner = 'classy-offline-account'
const storage = new Map<string, string>()
const entries = new Map<string, Response>()
const send = vi.fn<typeof fetch>()
const uploaded = () => Response.json({ counts: { attachments: 1 } })
const addFile = () => queueUpload('workspace', 'folder', [new File(['asset'], 'photo.png')])

beforeEach(() => {
  storage.set(owner, 'alice')
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: { request: async (_key: string, run: () => Promise<void>) => run() },
  })
  vi.stubGlobal('caches', {
    open: async () => ({
      keys: async () => [...entries.keys()].map(url => new Request(url)),
      put: async (path: string, copy: Response) => entries.set(new URL(path, 'https://app.test').href, copy),
      match: async (request: Request) => entries.get(request.url)?.clone(),
      delete: async (request: Request) => entries.delete(request.url),
    }),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  storage.clear()
  entries.clear()
})

it('requires an explicit retry after a lost reply and leaves note attachments to the journal', async () => {
  await addFile()
  const attachment = 'https://app.test/offline/attachments/note/photo'
  entries.set(attachment, new Response('photo'))
  send.mockRejectedValueOnce(new TypeError('Disconnected')).mockResolvedValueOnce(uploaded())
  await drainUploads()
  await drainUploads()
  expect(send).toHaveBeenCalledTimes(1)
  expect(entries.size).toBe(2)
  await warning.mock.calls.at(-1)?.[1].action.onClick()
  expect(success).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(2)
  const options = send.mock.calls[1][1]
  expect(options?.headers).toEqual({ 'X-Classy-Account': 'alice' })
  expect((options?.body as FormData).get('destinationFolderId')).toBe('folder')
  expect([...entries.keys()]).toEqual([attachment])
  expect(storage.size).toBe(1)
})

it('does not show workspace details or retry controls to a different account after switching mid-upload', async () => {
  await addFile()
  const reply = pending<Response>()
  send.mockReturnValueOnce(reply.promise)
  const draining = drainUploads()
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  storage.set(owner, 'bob')
  reply.resolve(Response.json({ counts: { skipped: 1 }, report: { warnings: [{ path: 'private.pdf', code: 'invalid_file', message: 'Unsupported format.' }] } }))
  await draining
  expect(warning).not.toHaveBeenCalled()
  expect(success).not.toHaveBeenCalled()
  expect(entries.size).toBe(1)
  storage.set(owner, 'alice')
  await drainUploads()
  expect(send).toHaveBeenCalledOnce()
  expect(warning).toHaveBeenCalledOnce()
})

it('ignores stale retry and discard controls once another tab removed the upload', async () => {
  await addFile()
  send.mockRejectedValueOnce(new TypeError('Disconnected'))
  await drainUploads()
  const { action, cancel } = warning.mock.calls[0][1]
  await cancel.onClick()
  expect(entries.size).toBe(0)
  await action.onClick()
  expect(send).toHaveBeenCalledOnce()
  expect(storage.size).toBe(1)
})
