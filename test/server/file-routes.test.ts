import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import { requireAgentContext, type AgentContext } from '@/server/agents/service'
import {
  deleteFileForUser,
  moveFileForAgent,
  moveFileForUser,
  permanentlyDeleteFileForUser,
  readFileContentForAgent,
  readFileContentForUser,
  renameFileForAgent,
  renameFileForUser,
  reserveFileForAgent,
  reserveFileForNote,
  resolveFileHrefForAgent,
  resolveFileHrefForNote,
  restoreFileForUser,
  uploadReservedFile,
  uploadReservedFileForAgent,
} from '@/server/files/service'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { endpoint as FileContentRoute } from '@/server/http/routes/workspaces/$workspaceId/files/$fileId/content'
import { endpoint as FileRoute } from '@/server/http/routes/workspaces/$workspaceId/files/$fileId'
import { endpoint as FileReserveRoute } from '@/server/http/routes/workspaces/$workspaceId/files/reserve'
import { endpoint as FileResolveRoute } from '@/server/http/routes/workspaces/$workspaceId/files/resolve'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/agents/service', async () => {
  const actual = await vi.importActual<typeof import('@/server/agents/service')>('@/server/agents/service')
  return {
    ...actual,
    requireAgentContext: vi.fn(),
  }
})

vi.mock('@/server/files/service', () => ({
  deleteFileForUser: vi.fn(),
  moveFileForAgent: vi.fn(),
  moveFileForUser: vi.fn(),
  permanentlyDeleteFileForUser: vi.fn(),
  readFileContentForAgent: vi.fn(),
  readFileContentForUser: vi.fn(),
  renameFileForAgent: vi.fn(),
  renameFileForUser: vi.fn(),
  reserveFileForAgent: vi.fn(),
  reserveFileForNote: vi.fn(),
  resolveFileHrefForAgent: vi.fn(),
  resolveFileHrefForNote: vi.fn(),
  restoreFileForUser: vi.fn(),
  uploadReservedFile: vi.fn(),
  uploadReservedFileForAgent: vi.fn(),
}))

vi.mock('@/server/workspace/events', () => ({
  publishWorkspaceEvent: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const requireAgentContextMock = vi.mocked(requireAgentContext)
const resolveFileHrefForNoteMock = vi.mocked(resolveFileHrefForNote)
const resolveFileHrefForAgentMock = vi.mocked(resolveFileHrefForAgent)
const reserveFileForNoteMock = vi.mocked(reserveFileForNote)
const reserveFileForAgentMock = vi.mocked(reserveFileForAgent)
const renameFileForUserMock = vi.mocked(renameFileForUser)
const renameFileForAgentMock = vi.mocked(renameFileForAgent)
const moveFileForUserMock = vi.mocked(moveFileForUser)
const moveFileForAgentMock = vi.mocked(moveFileForAgent)
const deleteFileForUserMock = vi.mocked(deleteFileForUser)
const restoreFileForUserMock = vi.mocked(restoreFileForUser)
const permanentlyDeleteFileForUserMock = vi.mocked(permanentlyDeleteFileForUser)
const readFileContentForUserMock = vi.mocked(readFileContentForUser)
const readFileContentForAgentMock = vi.mocked(readFileContentForAgent)
const uploadReservedFileMock = vi.mocked(uploadReservedFile)
const uploadReservedFileForAgentMock = vi.mocked(uploadReservedFileForAgent)
const publishWorkspaceEventMock = vi.mocked(publishWorkspaceEvent)

type WorkspaceHandler = (context: {
  params: { workspaceId: string }
  request: Request
}) => Promise<Response>

type FileHandler = (context: {
  params: { fileId: string; workspaceId: string }
  request: Request
}) => Promise<Response>

const resolveHandlers = FileResolveRoute.handlers as { GET: WorkspaceHandler }
const reserveHandlers = FileReserveRoute.handlers as { POST: WorkspaceHandler }
const fileHandlers = FileRoute.handlers as { DELETE: FileHandler; PATCH: FileHandler }
const contentHandlers = FileContentRoute.handlers as { GET: FileHandler; POST: FileHandler }

const agentContext = { agent: { id: 'agent_1' } } as AgentContext
const fileDto = {
  href: 'asset.png',
  id: 'file_1',
  kind: 'image',
  mimeType: 'image/png',
  name: 'asset.png',
  parentFolderId: null,
  path: 'asset.png',
  size: 12,
  state: 'ready',
} as const

function request(path: string, init?: RequestInit) {
  return new Request(`https://classy.test${path}`, init)
}

function agentHeaders() {
  return { authorization: 'Bearer clsy_agt_token' }
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

describe('file routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
    requireAgentContextMock.mockResolvedValue(agentContext)
  })

  it('rejects missing file resolve query parameters before auth or service work', async () => {
    const response = await resolveHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/resolve?noteId=note_1'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'noteId and href are required',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(requireSessionMock).not.toHaveBeenCalled()
    expect(requireAgentContextMock).not.toHaveBeenCalled()
    expect(resolveFileHrefForNoteMock).not.toHaveBeenCalled()
    expect(resolveFileHrefForAgentMock).not.toHaveBeenCalled()
  })

  it('resolves file hrefs for user requests', async () => {
    resolveFileHrefForNoteMock.mockResolvedValueOnce({ ...fileDto, renderUrl: '/content', resolvedPath: 'asset.png' })

    const response = await resolveHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/resolve?noteId=note_1&href=asset.png'),
    })

    await expect(response.json()).resolves.toMatchObject({ id: 'file_1', renderUrl: '/content' })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(resolveFileHrefForNoteMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'note_1', 'asset.png')
    expect(requireAgentContextMock).not.toHaveBeenCalled()
  })

  it('resolves file hrefs for agent requests', async () => {
    resolveFileHrefForAgentMock.mockResolvedValueOnce({ ...fileDto, renderUrl: '/content', resolvedPath: 'asset.png' })

    const response = await resolveHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/resolve?noteId=note_1&href=asset.png', {
        headers: agentHeaders(),
      }),
    })

    await expect(response.json()).resolves.toMatchObject({ id: 'file_1', renderUrl: '/content' })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(resolveFileHrefForAgentMock).toHaveBeenCalledWith(agentContext, 'workspace_1', 'note_1', 'asset.png')
    expect(requireSessionMock).not.toHaveBeenCalled()
  })

  it('wraps agent file auth failures without falling back to user sessions', async () => {
    requireAgentContextMock.mockRejectedValueOnce(new ApiError(401, 'Agent token expired or revoked'))

    const response = await resolveHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/resolve?noteId=note_1&href=asset.png', {
        headers: agentHeaders(),
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Agent token expired or revoked',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(requireSessionMock).not.toHaveBeenCalled()
    expect(resolveFileHrefForNoteMock).not.toHaveBeenCalled()
    expect(resolveFileHrefForAgentMock).not.toHaveBeenCalled()
  })

  it('reserves files for user and agent requests after parsing the body', async () => {
    reserveFileForNoteMock.mockResolvedValueOnce(fileDto)
    reserveFileForAgentMock.mockResolvedValueOnce({ ...fileDto, id: 'file_agent' })
    const body = { contentType: 'image/png', fileName: 'asset.png', noteId: 'note_1', size: 12 }

    const userResponse = await reserveHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/reserve', {
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })
    const agentResponse = await reserveHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/reserve', {
        body: JSON.stringify(body),
        headers: { ...agentHeaders(), 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })

    await expect(userResponse.json()).resolves.toMatchObject({ id: 'file_1' })
    await expect(agentResponse.json()).resolves.toMatchObject({ id: 'file_agent' })
    expect(userResponse.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(agentResponse.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(reserveFileForNoteMock).toHaveBeenCalledWith('user_1', { ...body, workspaceId: 'workspace_1' })
    expect(reserveFileForAgentMock).toHaveBeenCalledWith(agentContext, { ...body, workspaceId: 'workspace_1' })
  })

  it('rejects invalid file reserve payloads before user or agent auth', async () => {
    const response = await reserveHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/reserve', {
        body: JSON.stringify({ contentType: 'image/png', fileName: '', noteId: 'note_1', size: 0 }),
        headers: { ...agentHeaders(), 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
      issues: expect.any(Array),
    })
    expect(requireAgentContextMock).not.toHaveBeenCalled()
    expect(requireSessionMock).not.toHaveBeenCalled()
    expect(reserveFileForAgentMock).not.toHaveBeenCalled()
    expect(reserveFileForNoteMock).not.toHaveBeenCalled()
  })

  it('rejects agent trash and permanent delete requests without service calls or workspace events', async () => {
    const trashResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ trashed: true }),
        headers: { ...agentHeaders(), 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const deleteResponse = await fileHandlers.DELETE({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        headers: agentHeaders(),
        method: 'DELETE',
      }),
    })
    const trashBody = await expectRequestIdJson(trashResponse)
    const deleteBody = await expectRequestIdJson(deleteResponse)

    expect(trashResponse.status).toBe(403)
    expect(trashBody).toEqual({
      code: 'forbidden',
      error: 'Agents cannot trash or restore files',
      requestId: trashResponse.headers.get('X-Request-Id'),
    })
    expect(deleteResponse.status).toBe(403)
    expect(deleteBody).toEqual({
      code: 'forbidden',
      error: 'Agents cannot permanently delete files',
      requestId: deleteResponse.headers.get('X-Request-Id'),
    })
    expect(moveFileForAgentMock).not.toHaveBeenCalled()
    expect(renameFileForAgentMock).not.toHaveBeenCalled()
    expect(permanentlyDeleteFileForUserMock).not.toHaveBeenCalled()
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })

  it('lets agents move and rename files and publishes workspace events', async () => {
    moveFileForAgentMock.mockResolvedValueOnce({
      ...fileDto,
      parentFolderId: 'folder_1',
    } as unknown as Awaited<ReturnType<typeof moveFileForAgent>>)
    renameFileForAgentMock.mockResolvedValueOnce({
      ...fileDto,
      name: 'renamed.png',
    } as unknown as Awaited<ReturnType<typeof renameFileForAgent>>)

    const moveResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ parentFolderId: 'folder_1' }),
        headers: { ...agentHeaders(), 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const renameResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ name: 'renamed.png' }),
        headers: { ...agentHeaders(), 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })

    await expect(moveResponse.json()).resolves.toMatchObject({ parentFolderId: 'folder_1' })
    await expect(renameResponse.json()).resolves.toMatchObject({ name: 'renamed.png' })
    expect(moveFileForAgentMock).toHaveBeenCalledWith(agentContext, 'file_1', 'folder_1', 'workspace_1')
    expect(renameFileForAgentMock).toHaveBeenCalledWith(agentContext, 'file_1', 'renamed.png', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledTimes(2)
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({ type: 'entries.invalidate', workspaceId: 'workspace_1' })
  })

  it('lets users trash, restore, move, rename, and permanently delete files with events', async () => {
    restoreFileForUserMock.mockResolvedValueOnce({
      ...fileDto,
      state: 'ready',
    } as unknown as Awaited<ReturnType<typeof restoreFileForUser>>)
    moveFileForUserMock.mockResolvedValueOnce({
      ...fileDto,
      parentFolderId: 'folder_1',
    } as unknown as Awaited<ReturnType<typeof moveFileForUser>>)
    renameFileForUserMock.mockResolvedValueOnce({
      ...fileDto,
      name: 'renamed.png',
    } as unknown as Awaited<ReturnType<typeof renameFileForUser>>)

    const trashResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ trashed: true }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const restoreResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ trashed: false }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const moveResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ parentFolderId: 'folder_1' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const renameResponse = await fileHandlers.PATCH({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', {
        body: JSON.stringify({ name: 'renamed.png' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    })
    const deleteResponse = await fileHandlers.DELETE({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1', { method: 'DELETE' }),
    })

    expect(trashResponse.status).toBe(204)
    expect(trashResponse.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    await expect(restoreResponse.json()).resolves.toMatchObject({ id: 'file_1' })
    await expect(moveResponse.json()).resolves.toMatchObject({ parentFolderId: 'folder_1' })
    await expect(renameResponse.json()).resolves.toMatchObject({ name: 'renamed.png' })
    expect(deleteResponse.status).toBe(204)
    expect(deleteResponse.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(deleteFileForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1')
    expect(restoreFileForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1')
    expect(moveFileForUserMock).toHaveBeenCalledWith('user_1', 'file_1', 'folder_1', 'workspace_1')
    expect(renameFileForUserMock).toHaveBeenCalledWith('user_1', 'file_1', 'renamed.png', 'workspace_1')
    expect(permanentlyDeleteFileForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledTimes(5)
  })

  it.each([false, true])('serves file content with SVG security policy (trash=%s)', async (trash) => {
    readFileContentForUserMock.mockResolvedValueOnce({
      contentType: 'image/svg+xml',
      fileName: 'Hero "Logo" \\ draft.svg',
      stream: new ReadableStream(),
    })

    const response = await contentHandlers.GET({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content' + (trash ? '?trash=1' : '')),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(response.headers.get('Content-Disposition')).toBe(
      'inline; filename="Hero _Logo_ _ draft.svg"; filename*=UTF-8\'\'Hero%20%22Logo%22%20%5C%20draft.svg',
    )
    expect(response.headers.get('Content-Security-Policy')).toBe(
      "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    )
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(readFileContentForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1', trash, null)
  })

  it('returns an empty private response for a revalidated image', async () => {
    readFileContentForUserMock.mockResolvedValueOnce({
      contentType: 'image/png', fileName: 'Image.png', etag: '"revision"', stream: null,
    })
    const response = await contentHandlers.GET({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', { headers: { 'If-None-Match': '"revision"' } }),
    })
    expect(readFileContentForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1', false, '"revision"')
    expect(response.status).toBe(304)
    expect(response.body).toBeNull()
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache')
    expect(response.headers.get('ETag')).toBe('"revision"')
  })

  it('serves file content for agent requests without requiring a user session', async () => {
    readFileContentForAgentMock.mockResolvedValueOnce({
      contentType: 'application/pdf',
      fileName: 'Report.pdf',
      stream: new ReadableStream(),
    })

    const response = await contentHandlers.GET({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', {
        headers: agentHeaders(),
      }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe(
      'inline; filename="Report.pdf"; filename*=UTF-8\'\'Report.pdf',
    )
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(response.headers.get('Content-Type')).toBe('application/pdf')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(readFileContentForAgentMock).toHaveBeenCalledWith(agentContext, 'workspace_1', 'file_1')
    expect(readFileContentForUserMock).not.toHaveBeenCalled()
    expect(requireSessionMock).not.toHaveBeenCalled()
  })

  it('uploads reserved files for user and agent requests and publishes workspace events', async () => {
    uploadReservedFileMock.mockResolvedValueOnce(fileDto)
    uploadReservedFileForAgentMock.mockResolvedValueOnce({ ...fileDto, id: 'file_agent' })
    const userForm = new FormData()
    userForm.set('file', new File(['png'], 'asset.png', { type: 'image/png' }))
    const agentForm = new FormData()
    agentForm.set('file', new File(['png'], 'asset.png', { type: 'image/png' }))

    const userResponse = await contentHandlers.POST({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', {
        body: userForm,
        method: 'POST',
      }),
    })
    const agentResponse = await contentHandlers.POST({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', {
        body: agentForm,
        headers: agentHeaders(),
        method: 'POST',
      }),
    })

    await expect(userResponse.json()).resolves.toMatchObject({ id: 'file_1' })
    await expect(agentResponse.json()).resolves.toMatchObject({ id: 'file_agent' })
    expect(uploadReservedFileMock).toHaveBeenCalledWith('user_1', 'workspace_1', 'file_1', expect.any(File))
    expect(uploadReservedFileForAgentMock).toHaveBeenCalledWith(agentContext, 'workspace_1', 'file_1', expect.any(File))
    expect(publishWorkspaceEventMock).toHaveBeenCalledTimes(2)
  })

  it('rejects completion without file bytes', async () => {
    const response = await contentHandlers.POST({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', {
        body: '{}', headers: { 'Content-Type': 'application/json' }, method: 'POST',
      }),
    })
    expect(response.status).toBe(400)
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })

  it('returns the structured error shape when upload form data has no file', async () => {
    const response = await contentHandlers.POST({
      params: { fileId: 'file_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/file_1/content', {
        body: new FormData(),
        method: 'POST',
      }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toEqual({
      code: 'bad_request',
      error: 'File is required',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(uploadReservedFileMock).not.toHaveBeenCalled()
  })

  it('wraps auth failures with request ids', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await resolveHandlers.GET({
      params: { workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/files/resolve?noteId=note_1&href=asset.png'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('hides unexpected file service errors behind the structured error response and logs context', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const error = new Error('file exploded')
      readFileContentForAgentMock.mockRejectedValueOnce(error)

      const response = await contentHandlers.GET({
        params: { fileId: 'file_1', workspaceId: 'workspace_1' },
        request: request('/api/workspaces/workspace_1/files/file_1/content', {
          headers: agentHeaders(),
        }),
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
        method: 'GET',
        path: '/api/workspaces/workspace_1/files/file_1/content',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })
})
