// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FileViewer } from '@/features/workspace/files/file-viewer'
import type { FileAsset } from '@/lib/workspace/types'

const pdf = vi.hoisted(() => ({ openPdf: vi.fn(), paintPage: vi.fn() }))
vi.mock('@/lib/files/pdf', () => pdf)

const file: FileAsset = {
  id: '123', workspaceId: 'abc', parentFolderId: null,
  name: 'Sample.pdf', path: 'Sample.pdf', kind: 'document', mimeType: 'application/pdf',
  size: 128, state: 'ready', favorite: false, createdByUserId: null, createdByAgentId: null,
  createdAt: '2026-01-01', updatedAt: '2026-01-01', deletedAt: null,
  permissions: {
    canFavorite: true, canComment: false, canEditContent: false, canRename: false,
    canCreateChildren: false, canDuplicate: false, canMove: false, canDelete: false,
    canShare: false, canLock: false,
  },
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('reloads a replaced PDF from page one even when its ID and size are unchanged', async () => {
  const destroy = vi.fn()
  pdf.openPdf.mockReturnValueOnce({ destroy, promise: Promise.resolve({ numPages: 2 }) })
    .mockReturnValueOnce({ destroy: vi.fn(), promise: Promise.resolve({ numPages: 1 }) })
  const show = (updatedAt: string) => <FileViewer file={{ ...file, updatedAt }} onScrollChange={vi.fn()} />
  const { container, rerender } = render(show(file.updatedAt))
  container.firstElementChild!.scrollTo = vi.fn()
  const next = await screen.findByLabelText('Next page')
  await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false))
  fireEvent.click(next)
  await waitFor(() => expect(pdf.paintPage.mock.lastCall?.[1]).toBe(2))
  rerender(show('2026-01-02'))
  container.firstElementChild!.scrollTo = vi.fn()
  await screen.findByText('1 / 1')
  await waitFor(() => expect(pdf.paintPage.mock.lastCall?.[1]).toBe(1))
  expect(destroy).toHaveBeenCalledOnce()
  expect(pdf.openPdf).toHaveBeenCalledTimes(2)
})

it('bounds image zoom and resets the scale when switching files', () => {
  const show = (id: string) => (
    <FileViewer
      file={{ ...file, id, name: 'Photo.png', mimeType: 'image/png', kind: 'image' }}
      onScrollChange={vi.fn()}
    />
  )
  const { rerender } = render(show('first'))
  const zoom = screen.getByLabelText('Reset zoom')
  const plus = screen.getByLabelText('Zoom in')
  const minus = screen.getByLabelText('Zoom out')
  for (let i = 0; i < 15; i++) fireEvent.click(plus)
  expect(zoom.textContent).toBe('400%')
  expect(plus.hasAttribute('disabled')).toBe(true)
  fireEvent.click(zoom)
  expect(zoom.textContent).toBe('100%')
  for (let i = 0; i < 4; i++) fireEvent.click(minus)
  expect(zoom.textContent).toBe('25%')
  expect(minus.hasAttribute('disabled')).toBe(true)
  rerender(show('second'))
  expect(screen.getByLabelText('Reset zoom').textContent).toBe('100%')
  expect(screen.queryByLabelText('Next page')).toBeNull()
})
