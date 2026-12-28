import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, requireSession } from '@/server/api'
import { storeAvatarForUser, storeAvatarForWorkspace } from '@/server/avatars/service'
import { getWorkspaceSettingsForUser, updateWorkspaceSettingsForUser } from '@/server/workspace/settings'
import { endpoint as UserAvatarRoute } from '@/server/http/routes/user/avatar'
import { endpoint as WorkspaceAvatarRoute } from '@/server/http/routes/workspaces/$workspaceId/avatar'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/avatars/service', async () => {
  const actual = await vi.importActual<typeof import('@/server/avatars/service')>('@/server/avatars/service')
  return {
    ...actual,
    storeAvatarForUser: vi.fn(),
    storeAvatarForWorkspace: vi.fn(),
  }
})

vi.mock('@/server/workspace/settings', () => ({
  getWorkspaceSettingsForUser: vi.fn(),
  updateWorkspaceSettingsForUser: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const storeAvatarForUserMock = vi.mocked(storeAvatarForUser)
const storeAvatarForWorkspaceMock = vi.mocked(storeAvatarForWorkspace)
const getWorkspaceSettingsForUserMock = vi.mocked(getWorkspaceSettingsForUser)
const updateWorkspaceSettingsForUserMock = vi.mocked(updateWorkspaceSettingsForUser)

type UserAvatarHandler = (context: { request: Request }) => Promise<Response>
type WorkspaceAvatarHandler = (context: {
  params: { workspaceId: string }
  request: Request
}) => Promise<Response>

const userAvatarHandlers = UserAvatarRoute.handlers as { POST: UserAvatarHandler }
const workspaceAvatarHandlers = WorkspaceAvatarRoute.handlers as { POST: WorkspaceAvatarHandler }

function multipartRequest(path: string) {
  const formData = new FormData()
  const file = new File(['png'], 'avatar.png', { type: 'image/png' })
  formData.set('file', file)

  const request = new Request(`https://classy.test${path}`, { method: 'POST' })
  const formDataMock = vi.spyOn(request, 'formData').mockResolvedValue(formData)
  return { file, formDataMock, request }
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

describe('avatar upload routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
    storeAvatarForUserMock.mockResolvedValue('/api/avatars/user_1-avatar.png')
    storeAvatarForWorkspaceMock.mockResolvedValue('/api/avatars/workspace_1-avatar.png')
    getWorkspaceSettingsForUserMock.mockResolvedValue({
      role: 'owner',
    } as Awaited<ReturnType<typeof getWorkspaceSettingsForUser>>)
  })

  it('uploads user avatars after session authentication', async () => {
    const { file, formDataMock, request } = multipartRequest('/api/user/avatar')

    const response = await userAvatarHandlers.POST({ request })

    await expect(response.json()).resolves.toEqual({ url: '/api/avatars/user_1-avatar.png' })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(formDataMock).toHaveBeenCalledTimes(1)
    expect(storeAvatarForUserMock).toHaveBeenCalledWith('user_1', file)
  })

  it('rejects unauthenticated user avatar uploads before parsing multipart bodies', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
    const { formDataMock, request } = multipartRequest('/api/user/avatar')

    const response = await userAvatarHandlers.POST({ request })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(formDataMock).not.toHaveBeenCalled()
    expect(storeAvatarForUserMock).not.toHaveBeenCalled()
  })

  it('uploads workspace avatars after session authentication and workspace access', async () => {
    const { file, formDataMock, request } = multipartRequest('/api/workspaces/workspace_1/avatar')

    const response = await workspaceAvatarHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request,
    })

    await expect(response.json()).resolves.toEqual({ url: '/api/avatars/workspace_1-avatar.png' })
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(getWorkspaceSettingsForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1')
    expect(formDataMock).toHaveBeenCalledTimes(1)
    expect(storeAvatarForWorkspaceMock).toHaveBeenCalledWith('workspace_1', file)
    expect(updateWorkspaceSettingsForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1', {
      image: '/api/avatars/workspace_1-avatar.png',
    })
  })

  it('rejects unauthenticated workspace avatar uploads before parsing multipart bodies', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
    const { formDataMock, request } = multipartRequest('/api/workspaces/workspace_1/avatar')

    const response = await workspaceAvatarHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request,
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(getWorkspaceSettingsForUserMock).not.toHaveBeenCalled()
    expect(formDataMock).not.toHaveBeenCalled()
    expect(storeAvatarForWorkspaceMock).not.toHaveBeenCalled()
    expect(updateWorkspaceSettingsForUserMock).not.toHaveBeenCalled()
  })

  it('rejects unauthorized workspace avatar uploads before parsing multipart bodies', async () => {
    getWorkspaceSettingsForUserMock.mockRejectedValueOnce(new ApiError(404, 'Workspace not found'))
    const { formDataMock, request } = multipartRequest('/api/workspaces/workspace_1/avatar')

    const response = await workspaceAvatarHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request,
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Workspace not found',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(getWorkspaceSettingsForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1')
    expect(formDataMock).not.toHaveBeenCalled()
    expect(storeAvatarForWorkspaceMock).not.toHaveBeenCalled()
    expect(updateWorkspaceSettingsForUserMock).not.toHaveBeenCalled()
  })

  it('rejects non-owner workspace avatar uploads before parsing multipart bodies', async () => {
    getWorkspaceSettingsForUserMock.mockResolvedValueOnce({
      role: 'admin',
    } as Awaited<ReturnType<typeof getWorkspaceSettingsForUser>>)
    const { formDataMock, request } = multipartRequest('/api/workspaces/workspace_1/avatar')

    const response = await workspaceAvatarHandlers.POST({
      params: { workspaceId: 'workspace_1' },
      request,
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(403)
    expect(body).toEqual({
      code: 'forbidden',
      error: 'Only owners can update workspace profile',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(getWorkspaceSettingsForUserMock).toHaveBeenCalledWith('user_1', 'workspace_1')
    expect(formDataMock).not.toHaveBeenCalled()
    expect(storeAvatarForWorkspaceMock).not.toHaveBeenCalled()
    expect(updateWorkspaceSettingsForUserMock).not.toHaveBeenCalled()
  })
})
