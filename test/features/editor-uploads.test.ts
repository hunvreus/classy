// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { uploadNoteFile } from '@/lib/files/uploads'
import { HttpError } from '@/lib/http'
import { pending } from '../pending'
import { editorFileUploadExtension } from '@/lib/editor/file-uploads'
import { deleteFile, reserveNoteFile, uploadReservedFile, type UploadedFile } from '@/lib/files/api'

vi.mock('@/lib/files/api', () => ({
  deleteFile: vi.fn(async () => {}),
  reserveNoteFile: vi.fn(),
  uploadReservedFile: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { dismiss: vi.fn(), loading: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}))

const row: UploadedFile = {
  kind: 'image', id: 'photo', state: 'reserved', parentFolderId: null, size: 1,
  name: 'photo.png', href: '../images/photo.png', path: 'images/photo.png', mimeType: 'image/png',
}
let view: EditorView

function paste() {
  const upload = pending<UploadedFile>()
  vi.mocked(reserveNoteFile).mockResolvedValueOnce(row)
  vi.mocked(uploadReservedFile).mockReturnValueOnce(upload.promise)
  view = new EditorView({
    doc: 'A',
    parent: document.body,
    extensions: editorFileUploadExtension({
      enabled: true, workspaceId: 'workspace', noteId: 'note',
      allowed: { audio: true, images: true, video: true, documents: true },
      linkFormat: { path: 'relative', syntax: 'markdown', currentFolderPath: 'notes' },
    }, () => []),
  })
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const file = new File(['x'], row.name, { type: 'image/png' })
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } })
  view.contentDOM.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  return upload
}

afterEach(() => {
  view?.destroy()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('guards both web and desktop until the last overlapping upload settles', async () => {
  const notify = vi.fn(async (_busy: boolean) => {})
  vi.stubGlobal('classyPendingWork', notify)
  const first = pending<UploadedFile>()
  const second = pending<UploadedFile>()
  vi.mocked(reserveNoteFile).mockResolvedValue(row)
  vi.mocked(uploadReservedFile).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const input = { workspaceId: 'workspace', noteId: 'note', file: new File(['x'], row.name) }
  const canUnload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const one = uploadNoteFile(input)
  const two = uploadNoteFile(input)
  expect(canUnload()).toBe(false)
  first.resolve(row)
  await one
  expect(canUnload()).toBe(false)
  second.reject(new Error('Connection lost'))
  await expect(two).rejects.toThrow('Connection lost')
  expect(canUnload()).toBe(true)
  expect(notify.mock.calls).toEqual([[true], [false]])
})

it('leaves text and history untouched on an unsuccessful paste', async () => {
  const upload = paste()
  await vi.waitFor(() => expect(uploadReservedFile).toHaveBeenCalledOnce())
  upload.reject(new HttpError(400, 'Upload failed'))
  await vi.waitFor(() => expect(deleteFile).toHaveBeenCalledWith('workspace', row.id, undefined))
  expect(view.state.doc.toString()).toBe('A')
  expect(toast.error).toHaveBeenCalledOnce()
})

it('never trashes an upload after losing the server response', async () => {
  const upload = paste()
  await vi.waitFor(() => expect(uploadReservedFile).toHaveBeenCalledOnce())
  upload.reject(new HttpError(503, 'Connection lost'))
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
  expect(deleteFile).not.toHaveBeenCalled()
  expect(view.state.doc.toString()).toBe('A')
})

it('waits for durable bytes and maps the insertion point through edits', async () => {
  const upload = paste()
  await vi.waitFor(() => expect(uploadReservedFile).toHaveBeenCalledOnce())
  const before = view.state.doc.toString()
  view.dispatch({ changes: { from: 0, insert: 'B' } })
  upload.resolve({ ...row, href: row.path, state: 'ready' })
  await vi.waitFor(() => expect(view.state.doc.toString()).toContain('photo.png'))
  expect(before).toBe('A')
  expect(view.state.doc.toString()).toBe('B\n![photo.png](../images/photo.png)\nA')
  expect(deleteFile).not.toHaveBeenCalled()
})

it('reports a successful upload after navigation without editing a replacement document', async () => {
  const upload = paste()
  await vi.waitFor(() => expect(uploadReservedFile).toHaveBeenCalledOnce())
  view.destroy()
  upload.resolve({ ...row, state: 'ready' })
  await vi.waitFor(() => expect(toast.warning).toHaveBeenCalledOnce())
  expect(view.state.doc.toString()).toBe('A')
  expect(deleteFile).not.toHaveBeenCalled()
})
