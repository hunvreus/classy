import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveWorkspaceFile, uploadReservedFile } from '@/lib/files/api'

describe('file API uploads', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uploads bytes through the authenticated workspace endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ id: 'file_1' }))
    const file = new File(['hello'], 'hello.txt')
    await uploadReservedFile('workspace_1', 'file_1', file, 'owner')
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/workspaces/workspace_1/files/file_1/content')
    expect(options?.headers).toEqual({ 'X-Classy-Account': 'owner' })
    expect(options?.body).toBeInstanceOf(FormData)
    expect((options?.body as FormData).get('file')).toBe(file)
  })

  it('coalesces concurrent file resolve requests while the request is pending', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(Response.json({
      id: 'file_1',
      href: 'asset.png',
      kind: 'image',
      mimeType: 'image/png',
      name: 'asset.png',
      parentFolderId: null,
      path: 'asset.png',
      renderUrl: '/api/workspaces/workspace_1/files/file_1/content',
      resolvedPath: 'asset.png',
      size: 3,
      state: 'ready',
    }))

    const input = {
      href: `asset-${crypto.randomUUID()}.png`,
      noteId: 'note_1',
      workspaceId: 'workspace_1',
    }
    const [first, second] = await Promise.all([
      resolveWorkspaceFile(input),
      resolveWorkspaceFile(input),
    ])

    expect(first.renderUrl).toBe('/api/workspaces/workspace_1/files/file_1/content')
    expect(second.renderUrl).toBe('/api/workspaces/workspace_1/files/file_1/content')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
