import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import {
  createFolderForUser,
  deleteFolderForUser,
  moveFolderForUser,
  permanentlyDeleteFolderForUser,
  renameFolderForUser,
  restoreFolderForUser,
} from '@/server/workspace/folder'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { endpoint as FolderRoute } from '@/server/http/routes/workspaces/$workspaceId/folders/$folderId'
import { endpoint as FoldersRoute } from '@/server/http/routes/workspaces/$workspaceId/folders'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/workspace/folder', () => ({
  createFolderForUser: vi.fn(),
  deleteFolderForUser: vi.fn(),
  moveFolderForUser: vi.fn(),
  permanentlyDeleteFolderForUser: vi.fn(),
  renameFolderForUser: vi.fn(),
  restoreFolderForUser: vi.fn(),
}))

vi.mock('@/server/workspace/events', () => ({
  publishWorkspaceEvent: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const createFolderForUserMock = vi.mocked(createFolderForUser)
const deleteFolderForUserMock = vi.mocked(deleteFolderForUser)
const moveFolderForUserMock = vi.mocked(moveFolderForUser)
const permanentlyDeleteFolderForUserMock = vi.mocked(permanentlyDeleteFolderForUser)
const renameFolderForUserMock = vi.mocked(renameFolderForUser)
const restoreFolderForUserMock = vi.mocked(restoreFolderForUser)
const publishWorkspaceEventMock = vi.mocked(publishWorkspaceEvent)

type WorkspaceFolderHandler = (context: {
  params: { workspaceId: string }
  request: Request
}) => Promise<Response>

type FolderHandler = (context: {
  params: { folderId: string; workspaceId: string }
  request: Request
}) => Promise<Response>

const foldersHandlers = FoldersRoute.handlers as {
  POST: WorkspaceFolderHandler
}
const folderHandlers = FolderRoute.handlers as {
  DELETE: FolderHandler
  PATCH: FolderHandler
}

const folderDto = {
  createdAt: '2026-06-14T00:00:00.000Z',
  deletedAt: null,
  deletedBy: null,
  favorite: false,
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Folder',
  parentFolderId: null,
  permissions: {
    canComment: true,
    canCreateChildren: true,
    canDelete: true,
    canDuplicate: false,
    canEditContent: false,
    canFavorite: true,
    canLock: false,
    canMove: true,
    canRename: true,
    canShare: true,
  },
  updatedAt: '2026-06-14T00:00:00.000Z',
  workspaceId: 'workspace_1',
} as const

function request(path: string, init?: RequestInit) {
  return new Request(`https://classy.test${path}`, init)
}

function jsonRequest(path: string, method: 'PATCH' | 'POST', body: unknown) {
  return request(path, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method,
  })
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

function expectNoFolderSideEffects() {
  expect(createFolderForUserMock).not.toHaveBeenCalled()
  expect(deleteFolderForUserMock).not.toHaveBeenCalled()
  expect(restoreFolderForUserMock).not.toHaveBeenCalled()
  expect(moveFolderForUserMock).not.toHaveBeenCalled()
  expect(renameFolderForUserMock).not.toHaveBeenCalled()
  expect(permanentlyDeleteFolderForUserMock).not.toHaveBeenCalled()
  expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
}

describe('folder routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
  })

  it('creates root folders with created events', async () => {
    createFolderForUserMock.mockResolvedValueOnce(folderDto as Awaited<ReturnType<typeof createFolderForUser>>)

    const response = await foldersHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders', 'POST', {}),
    })

    await expect(response.json()).resolves.toEqual(folderDto)
    expect(response.status).toBe(201)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(createFolderForUserMock).toHaveBeenCalledWith('user_1', null, 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: folderDto,
      entryType: 'folder',
      type: 'entry.created',
      workspaceId: 'workspace_1',
    })
  })

  it('creates child folders with created events', async () => {
    const childFolder = { ...folderDto, id: 'folder_child', parentFolderId: 'folder_parent' }
    createFolderForUserMock.mockResolvedValueOnce(childFolder as Awaited<ReturnType<typeof createFolderForUser>>)

    const response = await foldersHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders', 'POST', { parentFolderId: 'folder_parent' }),
    })

    await expect(response.json()).resolves.toEqual(childFolder)
    expect(createFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_parent', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: childFolder,
      entryType: 'folder',
      type: 'entry.created',
      workspaceId: 'workspace_1',
    })
  })

  it('trashes folders with an invalidate event and no content response', async () => {
    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { trashed: true }),
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(deleteFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      type: 'entries.invalidate',
      workspaceId: 'workspace_1',
    })
  })

  it('restores folders with an invalidate event', async () => {
    restoreFolderForUserMock.mockResolvedValueOnce(folderDto as Awaited<ReturnType<typeof restoreFolderForUser>>)

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { trashed: false }),
    })

    await expect(response.json()).resolves.toEqual(folderDto)
    expect(restoreFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      type: 'entries.invalidate',
      workspaceId: 'workspace_1',
    })
  })

  it('moves folders to a folder with update events', async () => {
    const movedFolder = { ...folderDto, parentFolderId: 'folder_parent' }
    moveFolderForUserMock.mockResolvedValueOnce(movedFolder as Awaited<ReturnType<typeof moveFolderForUser>>)

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { parentFolderId: 'folder_parent' }),
    })

    await expect(response.json()).resolves.toEqual(movedFolder)
    expect(moveFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'folder_parent', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: movedFolder,
      entryType: 'folder',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('moves folders to root with update events', async () => {
    const movedFolder = { ...folderDto, parentFolderId: null }
    moveFolderForUserMock.mockResolvedValueOnce(movedFolder as Awaited<ReturnType<typeof moveFolderForUser>>)

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { parentFolderId: null }),
    })

    await expect(response.json()).resolves.toEqual(movedFolder)
    expect(moveFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', null, 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: movedFolder,
      entryType: 'folder',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('renames folders with update events', async () => {
    const renamedFolder = { ...folderDto, name: 'Renamed folder' }
    renameFolderForUserMock.mockResolvedValueOnce(renamedFolder as Awaited<ReturnType<typeof renameFolderForUser>>)

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { name: 'Renamed folder' }),
    })

    await expect(response.json()).resolves.toEqual(renamedFolder)
    expect(renameFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'Renamed folder', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: renamedFolder,
      entryType: 'folder',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('uses folder update branch priority for multi-field payloads', async () => {
    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', {
        name: 'Ignored name',
        parentFolderId: 'folder_parent',
        trashed: true,
      }),
    })

    expect(response.status).toBe(204)
    expect(deleteFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'workspace_1')
    expect(restoreFolderForUserMock).not.toHaveBeenCalled()
    expect(moveFolderForUserMock).not.toHaveBeenCalled()
    expect(renameFolderForUserMock).not.toHaveBeenCalled()
    expect(permanentlyDeleteFolderForUserMock).not.toHaveBeenCalled()
    expect(createFolderForUserMock).not.toHaveBeenCalled()
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      type: 'entries.invalidate',
      workspaceId: 'workspace_1',
    })
  })

  it('uses folder restore priority over move and rename payloads', async () => {
    restoreFolderForUserMock.mockResolvedValueOnce(folderDto as Awaited<ReturnType<typeof restoreFolderForUser>>)

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', {
        name: 'Ignored name',
        parentFolderId: 'folder_parent',
        trashed: false,
      }),
    })

    await expect(response.json()).resolves.toEqual(folderDto)
    expect(restoreFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'workspace_1')
    expect(deleteFolderForUserMock).not.toHaveBeenCalled()
    expect(moveFolderForUserMock).not.toHaveBeenCalled()
    expect(renameFolderForUserMock).not.toHaveBeenCalled()
    expect(permanentlyDeleteFolderForUserMock).not.toHaveBeenCalled()
    expect(createFolderForUserMock).not.toHaveBeenCalled()
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      type: 'entries.invalidate',
      workspaceId: 'workspace_1',
    })
  })

  it('rejects invalid JSON before folder mutation services run', async () => {
    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/folders/folder_1', {
        body: '{',
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid JSON body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoFolderSideEffects()
  })

  it('rejects empty folder updates before folder mutation services run', async () => {
    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', {}),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(body.issues).toEqual([
      expect.objectContaining({
        message: 'At least one field is required',
      }),
    ])
    expectNoFolderSideEffects()
  })

  it('rejects blank folder names before folder mutation services run', async () => {
    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', { name: '   ' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(body.issues).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('>=1'),
        path: ['name'],
      }),
    ])
    expectNoFolderSideEffects()
  })

  it('rejects invalid create JSON before folder create services run', async () => {
    const response = await foldersHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/folders', {
        body: '{',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid JSON body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoFolderSideEffects()
  })

  it('wraps missing-session errors before POST body validation', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await foldersHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders', 'POST', { parentFolderId: 123 }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoFolderSideEffects()
  })

  it('wraps missing-session errors before PATCH body validation', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await folderHandlers.PATCH({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/folder_1', 'PATCH', {}),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoFolderSideEffects()
  })

  it('permanently deletes folders with invalidate events', async () => {
    const response = await folderHandlers.DELETE({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/folders/folder_1', { method: 'DELETE' }),
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(permanentlyDeleteFolderForUserMock).toHaveBeenCalledWith('user_1', 'folder_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      type: 'entries.invalidate',
      workspaceId: 'workspace_1',
    })
  })

  it('wraps missing-session errors before DELETE services run', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await folderHandlers.DELETE({
      params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/folders/folder_1', { method: 'DELETE' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoFolderSideEffects()
  })

  it('wraps folder domain errors with request ids', async () => {
    restoreFolderForUserMock.mockRejectedValueOnce(new ApiError(404, 'Folder not found'))

    const response = await folderHandlers.PATCH({
      params: { folderId: 'missing_folder', workspaceId: 'workspace_1' },
      request: jsonRequest('/api/workspaces/workspace_1/folders/missing_folder', 'PATCH', { trashed: false }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Folder not found',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })

  it('wraps unexpected folder route errors with request logging', async () => {
    const error = new Error('database unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    permanentlyDeleteFolderForUserMock.mockRejectedValueOnce(error)

    try {
      const response = await folderHandlers.DELETE({
        params: { folderId: 'folder_1', workspaceId: 'workspace_1' },
        request: request('/api/workspaces/workspace_1/folders/folder_1', { method: 'DELETE' }),
      })
      const body = await expectRequestIdJson(response)

      expect(response.status).toBe(500)
      expect(body).toEqual({
        code: 'internal_server_error',
        error: 'Internal server error',
        requestId: response.headers.get('X-Request-Id'),
      })
      expect(consoleError).toHaveBeenCalledWith('[api] request failed', {
        error,
        errorCode: 'internal_server_error',
        method: 'DELETE',
        path: '/api/workspaces/workspace_1/folders/folder_1',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })
})
