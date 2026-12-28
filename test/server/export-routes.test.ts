import { Readable } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import {
  createExportForUser,
  listWorkspaceExportsForUser,
  readExportContentForUser,
} from '@/server/exports/service'
import { endpoint as ExportContentRoute } from '@/server/http/routes/workspaces/$workspaceId/exports/$exportId/content'
import { endpoint as ExportsRoute } from '@/server/http/routes/workspaces/$workspaceId/exports'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/exports/service', () => ({
  createExportForUser: vi.fn(),
  exportContentDisposition: (fileName: string) =>
    `attachment; filename="${fileName.replace(/["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  listWorkspaceExportsForUser: vi.fn(),
  readExportContentForUser: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const createExportForUserMock = vi.mocked(createExportForUser)
const listWorkspaceExportsForUserMock = vi.mocked(listWorkspaceExportsForUser)
const readExportContentForUserMock = vi.mocked(readExportContentForUser)

type ExportHandler = (context: {
  params: { workspaceId: string }
  request: Request
}) => Promise<Response>

type ExportContentHandler = (context: {
  params: { exportId: string; workspaceId: string }
  request: Request
}) => Promise<Response>

const exportHandlers = ExportsRoute.handlers as {
  GET: ExportHandler
  POST: ExportHandler
}
const exportContentHandlers = ExportContentRoute.handlers as {
  GET: ExportContentHandler
}

describe('workspace export routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
  })

  it('lists workspace exports for the session user', async () => {
    const exports = [{ id: 'export_1', workspaceId: 'workspace_1' }]
    listWorkspaceExportsForUserMock.mockResolvedValueOnce(exports as Awaited<ReturnType<typeof listWorkspaceExportsForUser>>)

    const response = await exportHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: new Request('https://classy.test/api/workspaces/workspace_1/exports'),
    })

    await expect(response.json()).resolves.toEqual({ exports })
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(listWorkspaceExportsForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1')
  })

  it.each([
    ['folder export with absent resource id', 'folder', {}, null],
    ['folder export with explicit null resource id', 'folder', { resourceId: null }, null],
    ['folder export with string resource id', 'folder', { resourceId: 'folder_1' }, 'folder_1'],
    ['note export with string resource id', 'note', { resourceId: 'note_1' }, 'note_1'],
  ])('creates a %s', async (_label, scope, resourceInput, expectedResourceId) => {
    const row = { id: 'export_1', status: 'queued', workspaceId: 'workspace_1' }
    createExportForUserMock.mockResolvedValueOnce(row as Awaited<ReturnType<typeof createExportForUser>>)

    const response = await exportHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: new Request('https://classy.test/api/workspaces/workspace_1/exports', {
        body: JSON.stringify({
          format: 'html',
          includeFiles: false,
          scope,
          ...resourceInput,
        }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })

    await expect(response.json()).resolves.toEqual(row)
    expect(response.status).toBe(202)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(createExportForUserMock).toHaveBeenCalledWith('user_1', {
      format: 'html',
      includeFiles: false,
      resourceId: expectedResourceId,
      scope,
      workspaceId: 'workspace_1',
    })
  })

  it('serves export content with download headers and a request id', async () => {
    readExportContentForUserMock.mockResolvedValueOnce({
      contentType: 'application/zip',
      fileName: 'Quarter "Plan" \\ ok.zip',
      stream: Readable.from([Buffer.from('zip-bytes')]),
    } as Awaited<ReturnType<typeof readExportContentForUser>>)

    const response = await exportContentHandlers.GET({
      params: { exportId: 'export_1', workspaceId: 'workspace_1' },
      request: new Request('https://classy.test/api/workspaces/workspace_1/exports/export_1/content'),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="Quarter _Plan_ _ ok.zip"; filename*=UTF-8\'\'Quarter%20%22Plan%22%20%5C%20ok.zip',
    )
    expect(response.headers.get('Content-Type')).toBe('application/zip')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(readExportContentForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'export_1')
  })

  it('wraps export route errors with the structured request id response', async () => {
    listWorkspaceExportsForUserMock.mockRejectedValueOnce(new ApiError(403, 'Forbidden'))

    const response = await exportHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: new Request('https://classy.test/api/workspaces/workspace_1/exports'),
    })
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'forbidden',
      error: 'Forbidden',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('wraps missing-session errors before export services run', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await exportHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: new Request('https://classy.test/api/workspaces/workspace_1/exports'),
    })
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(listWorkspaceExportsForUserMock).not.toHaveBeenCalled()
  })
})
