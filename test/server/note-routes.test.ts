import { beforeEach, describe, expect, it, vi } from 'vitest'

import { openCollabSession } from '@/server/collab/credentials'
import { ApiError, requireSession } from '@/server/api'
import {
  createNoteForUser,
  deleteNoteForUser,
  duplicateNoteForUser,
  getNoteForUser,
  moveNoteForUser,
  permanentlyDeleteNoteForUser,
  restoreNoteForUser,
  updateNoteContentForUser,
  updateNoteLocksForUser,
} from '@/server/workspace/note'
import { publishWorkspaceEvent } from '@/server/workspace/events'
import { endpoint as CreateNoteRoute } from '@/server/http/routes/workspaces/$workspaceId/notes'
import { endpoint as NoteRoute } from '@/server/http/routes/workspaces/$workspaceId/notes/$noteId'
import { endpoint as DuplicateNoteRoute } from '@/server/http/routes/workspaces/$workspaceId/notes/$noteId/duplicate'

vi.mock('@/server/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/api')>('@/server/api')
  return {
    ...actual,
    requireSession: vi.fn(),
  }
})

vi.mock('@/server/collab/credentials', () => ({ openCollabSession: vi.fn() }))

vi.mock('@/server/workspace/note', () => ({
  createNoteForUser: vi.fn(),
  deleteNoteForUser: vi.fn(),
  duplicateNoteForUser: vi.fn(),
  getNoteForUser: vi.fn(),
  moveNoteForUser: vi.fn(),
  permanentlyDeleteNoteForUser: vi.fn(),
  restoreNoteForUser: vi.fn(),
  updateNoteContentForUser: vi.fn(),
  updateNoteLocksForUser: vi.fn(),
}))

vi.mock('@/server/workspace/events', () => ({
  publishWorkspaceEvent: vi.fn(),
}))

const requireSessionMock = vi.mocked(requireSession)
const getNoteForUserMock = vi.mocked(getNoteForUser)
const permanentlyDeleteNoteForUserMock = vi.mocked(permanentlyDeleteNoteForUser)
const deleteNoteForUserMock = vi.mocked(deleteNoteForUser)
const restoreNoteForUserMock = vi.mocked(restoreNoteForUser)
const moveNoteForUserMock = vi.mocked(moveNoteForUser)
const updateNoteLocksForUserMock = vi.mocked(updateNoteLocksForUser)
const updateNoteContentForUserMock = vi.mocked(updateNoteContentForUser)
const duplicateNoteForUserMock = vi.mocked(duplicateNoteForUser)
const publishWorkspaceEventMock = vi.mocked(publishWorkspaceEvent)

type NoteHandler = (context: {
  params: { noteId: string; workspaceId: string }
  request: Request
}) => Promise<Response>

const noteHandlers = NoteRoute.handlers as {
  DELETE: NoteHandler
  GET: NoteHandler
  PATCH: NoteHandler
}
const duplicateHandlers = DuplicateNoteRoute.handlers as {
  POST: NoteHandler
}

const noteDto = {
  content: 'Body',
  id: 'note_1',
  locked: false,
  name: 'Note',
  parentFolderId: null,
  workspaceId: 'workspace_1',
} as const

function request(path: string, init?: RequestInit) {
  return new Request(`https://classy.test${path}`, init)
}

function patchRequest(path: string, body: unknown) {
  return request(path, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'PATCH',
  })
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

function expectNoMutationServices() {
  expect(deleteNoteForUserMock).not.toHaveBeenCalled()
  expect(restoreNoteForUserMock).not.toHaveBeenCalled()
  expect(moveNoteForUserMock).not.toHaveBeenCalled()
  expect(updateNoteLocksForUserMock).not.toHaveBeenCalled()
  expect(updateNoteContentForUserMock).not.toHaveBeenCalled()
  expect(permanentlyDeleteNoteForUserMock).not.toHaveBeenCalled()
  expect(duplicateNoteForUserMock).not.toHaveBeenCalled()
  expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
}

describe('note routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    requireSessionMock.mockResolvedValue({ user: { id: 'user_1' } } as Awaited<ReturnType<typeof requireSession>>)
  })

  it.each(['plain', 'open', 'fallback'])('keeps creation credentials private and optional (%s)', async mode => {
    vi.mocked(createNoteForUser).mockResolvedValueOnce(noteDto as Awaited<ReturnType<typeof createNoteForUser>>)
    const opening = {
      locked: false as const, token: 'private', expiresAt: 'soon', endpoint: 'ws://localhost', room: 'room',
      initialContent: 'Body', initialState: 'state',
      user: { id: 'user_1', kind: 'user' as const, name: null, email: null, handle: null, image: null },
    }
    if (mode === 'fallback') vi.mocked(openCollabSession).mockRejectedValueOnce(new Error('Unavailable'))
    else vi.mocked(openCollabSession).mockResolvedValueOnce(opening)
    const { POST } = CreateNoteRoute.handlers as { POST: NoteHandler }
    const response = await POST({
      params: { noteId: noteDto.id, workspaceId: noteDto.workspaceId },
      request: request('/api/workspaces/workspace_1/notes', {
        method: 'POST', body: JSON.stringify(mode === 'plain' ? {} : { includeSession: true }),
      }),
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual(mode === 'open' ? { ...noteDto, session: opening } : noteDto)
    expect(openCollabSession).toHaveBeenCalledTimes(mode === 'plain' ? 0 : 1)
    expect(createNoteForUser).toHaveBeenCalledOnce()
    expect(publishWorkspaceEvent).toHaveBeenCalledWith({
      type: 'entry.created', entryType: 'note', entry: noteDto, workspaceId: noteDto.workspaceId,
    })
  })

  it('gets a note for the session user', async () => {
    getNoteForUserMock.mockResolvedValueOnce(noteDto as Awaited<ReturnType<typeof getNoteForUser>>)

    const response = await noteHandlers.GET({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1'),
    })

    await expect(response.json()).resolves.toEqual(noteDto)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(getNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
  })

  it('permanently deletes notes and publishes removal events', async () => {
    const response = await noteHandlers.DELETE({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1', { method: 'DELETE' }),
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(permanentlyDeleteNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entryType: 'note',
      id: 'note_1',
      type: 'entry.removed',
      workspaceId: 'workspace_1',
    })
  })

  it('trashes notes with removal events', async () => {
    deleteNoteForUserMock.mockResolvedValueOnce({ ...noteDto, trashed: true } as unknown as Awaited<ReturnType<typeof deleteNoteForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { trashed: true }),
    })

    await expect(response.json()).resolves.toMatchObject({ id: 'note_1', trashed: true })
    expect(deleteNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entryType: 'note',
      id: 'note_1',
      type: 'entry.removed',
      workspaceId: 'workspace_1',
    })
  })

  it('restores notes with restored events', async () => {
    restoreNoteForUserMock.mockResolvedValueOnce(noteDto as Awaited<ReturnType<typeof restoreNoteForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { trashed: false }),
    })

    await expect(response.json()).resolves.toEqual(noteDto)
    expect(restoreNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: noteDto,
      entryType: 'note',
      type: 'entry.restored',
      workspaceId: 'workspace_1',
    })
  })

  it('moves notes to a folder and publishes update events', async () => {
    const movedToFolder = { ...noteDto, parentFolderId: 'folder_1' }
    moveNoteForUserMock.mockResolvedValueOnce(movedToFolder as Awaited<ReturnType<typeof moveNoteForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { parentFolderId: 'folder_1' }),
    })

    await expect(response.json()).resolves.toEqual(movedToFolder)
    expect(moveNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'folder_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: movedToFolder,
      entryType: 'note',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('moves notes to root and publishes update events', async () => {
    const movedToRoot = { ...noteDto, parentFolderId: null }
    moveNoteForUserMock.mockResolvedValueOnce(movedToRoot as Awaited<ReturnType<typeof moveNoteForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { parentFolderId: null }),
    })

    await expect(response.json()).resolves.toEqual(movedToRoot)
    expect(moveNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', null, 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: movedToRoot,
      entryType: 'note',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('updates note locks with update events', async () => {
    const lockedNote = { ...noteDto, locked: true }
    updateNoteLocksForUserMock.mockResolvedValueOnce(lockedNote as Awaited<ReturnType<typeof updateNoteLocksForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { locked: true }),
    })

    await expect(response.json()).resolves.toEqual(lockedNote)
    expect(updateNoteLocksForUserMock).toHaveBeenCalledWith('user_1', 'note_1', { locked: true }, 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: lockedNote,
      entryType: 'note',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('updates note unlocks with update events', async () => {
    const unlockedNote = { ...noteDto, name: 'Unlocked note', locked: false }
    updateNoteLocksForUserMock.mockResolvedValueOnce(unlockedNote as Awaited<ReturnType<typeof updateNoteLocksForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { locked: false }),
    })

    await expect(response.json()).resolves.toEqual(unlockedNote)
    expect(updateNoteLocksForUserMock).toHaveBeenCalledWith('user_1', 'note_1', { locked: false }, 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: unlockedNote,
      entryType: 'note',
      type: 'entry.updated',
      workspaceId: 'workspace_1',
    })
  })

  it('leaves content notifications to the checkpoint that knows whether the name changed', async () => {
    const contentNote = { ...noteDto, content: 'Next body' }
    updateNoteContentForUserMock.mockResolvedValueOnce(contentNote as Awaited<ReturnType<typeof updateNoteContentForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', { content: 'Next body', expectedContent: 'Original' }),
    })

    await expect(response.json()).resolves.toEqual(contentNote)
    expect(updateNoteContentForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'Next body', 'workspace_1', 'Original')
    expect(publishWorkspaceEventMock).not.toHaveBeenCalled()
  })

  it('uses note update branch priority for multi-field payloads', async () => {
    const deletedNote = { ...noteDto }
    deleteNoteForUserMock.mockResolvedValueOnce(deletedNote as Awaited<ReturnType<typeof deleteNoteForUser>>)

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', {
        content: 'Ignored content',
        locked: true,
        parentFolderId: 'folder_1',
        trashed: true,
      }),
    })

    await expect(response.json()).resolves.toEqual(deletedNote)
    expect(deleteNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
    expect(restoreNoteForUserMock).not.toHaveBeenCalled()
    expect(moveNoteForUserMock).not.toHaveBeenCalled()
    expect(updateNoteLocksForUserMock).not.toHaveBeenCalled()
    expect(updateNoteContentForUserMock).not.toHaveBeenCalled()
    expect(permanentlyDeleteNoteForUserMock).not.toHaveBeenCalled()
    expect(duplicateNoteForUserMock).not.toHaveBeenCalled()
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entryType: 'note',
      id: 'note_1',
      type: 'entry.removed',
      workspaceId: 'workspace_1',
    })
  })

  it('rejects invalid JSON before note mutation services run', async () => {
    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1', {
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
    expectNoMutationServices()
  })

  it('rejects empty note updates before note mutation services run', async () => {
    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', {}),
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
    expectNoMutationServices()
  })

  it('duplicates notes with created events', async () => {
    const duplicate = { ...noteDto, id: 'note_copy', name: 'Note copy' }
    duplicateNoteForUserMock.mockResolvedValueOnce(duplicate as Awaited<ReturnType<typeof duplicateNoteForUser>>)

    const response = await duplicateHandlers.POST({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1/duplicate', { method: 'POST' }),
    })

    await expect(response.json()).resolves.toEqual(duplicate)
    expect(response.status).toBe(201)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(duplicateNoteForUserMock).toHaveBeenCalledWith('user_1', 'note_1', 'workspace_1')
    expect(publishWorkspaceEventMock).toHaveBeenCalledWith({
      entry: duplicate,
      entryType: 'note',
      type: 'entry.created',
      workspaceId: 'workspace_1',
    })
  })

  it('wraps note domain errors with request ids', async () => {
    getNoteForUserMock.mockRejectedValueOnce(new ApiError(404, 'Note not found'))

    const response = await noteHandlers.GET({
      params: { noteId: 'missing_note', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/missing_note'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 'not_found',
      error: 'Note not found',
      requestId: response.headers.get('X-Request-Id'),
    })
  })

  it('wraps unexpected delete route errors with request logging', async () => {
    const error = new Error('database unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    permanentlyDeleteNoteForUserMock.mockRejectedValueOnce(error)

    try {
      const response = await noteHandlers.DELETE({
        params: { noteId: 'note_1', workspaceId: 'workspace_1' },
        request: request('/api/workspaces/workspace_1/notes/note_1', { method: 'DELETE' }),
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
        path: '/api/workspaces/workspace_1/notes/note_1',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
      })
    } finally {
      consoleError.mockRestore()
    }
  })

  it('wraps missing-session errors before GET services run', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await noteHandlers.GET({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1'),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(getNoteForUserMock).not.toHaveBeenCalled()
    expectNoMutationServices()
  })

  it('wraps missing-session errors before PATCH services run', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await noteHandlers.PATCH({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: patchRequest('/api/workspaces/workspace_1/notes/note_1', {}),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoMutationServices()
  })

  it('wraps missing-session errors before DELETE services run', async () => {
    requireSessionMock.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))

    const response = await noteHandlers.DELETE({
      params: { noteId: 'note_1', workspaceId: 'workspace_1' },
      request: request('/api/workspaces/workspace_1/notes/note_1', { method: 'DELETE' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Unauthorized',
      requestId: response.headers.get('X-Request-Id'),
    })
    expectNoMutationServices()
  })
})
