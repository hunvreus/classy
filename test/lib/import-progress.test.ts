// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { startSidebarUpload } from '@/features/workspace/imports/progress'
import type { ImportArtifact } from '@/lib/imports/api'
import { uploadWorkspaceFiles, type WorkspaceUploadResult } from '@/lib/uploads/api'
import { toast } from 'sonner'

vi.mock('@/lib/uploads/api', async (loadOriginal) => {
  const original = await loadOriginal<typeof import('@/lib/uploads/api')>()
  return {
    ...original,
    uploadWorkspaceFiles: vi.fn(),
  }
})

vi.mock('sonner', () => ({
  toast: {
    dismiss: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}))

describe('sidebar upload progress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows upload progress and success from the synchronous upload request', async () => {
    const result = uploadResult()
    vi.mocked(uploadWorkspaceFiles).mockResolvedValue(result)

    await startUpload()

    expect(uploadWorkspaceFiles).toHaveBeenCalledWith('workspace_1', {
      destinationFolderId: null,
      files: [expect.any(File)],
    })
    expect(toast.loading).toHaveBeenCalledWith('Uploading "note.md" into Root...', {
      id: expect.any(String),
    })
    expect(toast.success).toHaveBeenCalledWith('Added 1 note.', {
      id: expect.any(String),
    })
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('summarizes upload warnings in the same sonner', async () => {
    const result = uploadResult({ warnings: 2 })
    result.report.warnings = [
      { path: 'data.bin', code: 'unsupported_type', message: 'Unsupported attachment type skipped' },
      { path: 'picture.jpg', code: 'uploads_disabled', message: 'Disabled' },
    ]
    vi.mocked(uploadWorkspaceFiles).mockResolvedValue(result)

    await startUpload()

    expect(toast.loading).toHaveBeenCalledWith('Uploading "note.md" into Root...', {
      id: expect.any(String),
    })
    expect(toast.warning).toHaveBeenCalledWith('Added 1 note.', {
      description: '“data.bin” was skipped because this file type isn’t supported. Plus 1 more warning.',
      id: expect.any(String),
    })
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each([
    ['capacity_exceeded', 'Workspace storage limit reached.'],
    ['invalid_file', 'Invalid PNG file'],
  ] as const)('explains a %s warning on a partial upload', async (code, message) => {
    const result = uploadResult({ warnings: 1, skipped: 1 })
    result.report.warnings = [{ path: 'image.png', code, message }]
    vi.mocked(uploadWorkspaceFiles).mockResolvedValue(result)
    await startUpload()
    expect(toast.warning).toHaveBeenCalledWith('Added 1 note.', {
      description: `“image.png” was skipped. ${message}`,
      id: expect.any(String),
    })
  })

  it('names a skipped file and explains why in the original toast', async () => {
    const result = uploadResult({ notes: 0, warnings: 1, skipped: 1 })
    result.report.warnings = [{ path: 'archive.zip', code: 'unsupported_type', message: 'Unsupported attachment type skipped' }]
    vi.mocked(uploadWorkspaceFiles).mockResolvedValue(result)
    await startUpload()
    expect(toast.error).toHaveBeenCalledWith('Couldn’t upload “archive.zip”', {
      id: vi.mocked(toast.loading).mock.calls[0][1]?.id,
      description: 'ZIP attachments aren’t supported. Use Import for Markdown or Obsidian archives.',
    })
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('dismisses cancellations without reporting a failure', async () => {
    const error = new DOMException('Cancelled', 'AbortError')
    vi.mocked(uploadWorkspaceFiles).mockRejectedValue(error)
    await expect(startUpload()).rejects.toBe(error)
    expect(toast.dismiss).toHaveBeenCalledWith(vi.mocked(toast.loading).mock.calls[0][1]?.id)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('surfaces upload errors in the same sonner', async () => {
    vi.mocked(uploadWorkspaceFiles).mockRejectedValue(new Error('Upload failed.'))

    await expect(startUpload()).rejects.toThrow('Upload failed.')

    expect(toast.loading).toHaveBeenCalledWith('Uploading "note.md" into Root...', {
      id: expect.any(String),
    })
    expect(toast.error).toHaveBeenCalledWith('Upload failed', {
      description: 'The request could not be completed. Try again, or check back later.',
      id: expect.any(String),
    })
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

function startUpload() {
  return startSidebarUpload({
    destinationFolderId: null,
    destinationLabel: 'Root',
    files: [new File(['content'], 'note.md', { type: 'text/markdown' })],
    queryClient: new QueryClient(),
    workspaceId: 'workspace_1',
  })
}

function uploadResult(counts: ImportArtifact['counts'] = {}): WorkspaceUploadResult {
  return {
    counts: { attachments: 0, folders: 0, notes: 1, warnings: 0, ...counts },
    created: [{ kind: 'note' as const, id: 'note_1' }],
    report: { warnings: [] },
  }
}
