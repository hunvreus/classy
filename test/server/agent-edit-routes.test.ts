import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { agentInstanceId, applyAgentEdits, applyAgentOps, createAgentFolder, createAgentNote, updateAgentPresence } from '@/server/agents/api'
import { normalizeAgentRole, requireAgentContext, type AgentContext } from '@/server/agents/service'
import { ApiError } from '@/server/api'
import { endpoint as AgentEditsRoute } from '@/server/http/routes/agent/notes/$noteId/edits'
import { endpoint as AgentOpsRoute } from '@/server/http/routes/agent/notes/$noteId/ops'
import { endpoint as AgentNotesRoute } from '@/server/http/routes/agent/notes'
import { endpoint as AgentFoldersRoute } from '@/server/http/routes/agent/folders'

vi.mock('@/server/agents/api', async () => {
  const actual = await vi.importActual<typeof import('@/server/agents/api')>('@/server/agents/api')
  return {
    ...actual,
    applyAgentEdits: vi.fn(),
    applyAgentOps: vi.fn(),
    createAgentFolder: vi.fn(),
    createAgentNote: vi.fn(),
    updateAgentPresence: vi.fn(),
  }
})

vi.mock('@/server/agents/service', async () => {
  const actual = await vi.importActual<typeof import('@/server/agents/service')>('@/server/agents/service')
  return {
    ...actual,
    requireAgentContext: vi.fn(),
  }
})

type AgentNoteHandler = (context: {
  params: { noteId: string }
  request: Request
}) => Promise<Response>

const editsHandlers = AgentEditsRoute.handlers as {
  POST: AgentNoteHandler
}
const opsHandlers = AgentOpsRoute.handlers as {
  POST: AgentNoteHandler
}
const notesHandlers = AgentNotesRoute.handlers as {
  POST: (context: { request: Request }) => Promise<Response>
}
const foldersHandlers = AgentFoldersRoute.handlers as {
  POST: (context: { request: Request }) => Promise<Response>
}

const agentContext = { agent: { id: 'agent_1' } } as AgentContext
const editResult = {
  appliedCount: 1,
  mutationBase: { revision: 2, token: 'rev-2' },
  ok: true,
  revision: 2,
  selection: null,
}
const opsResult = {
  mutationBase: { revision: 2, token: 'rev-2' },
  ok: true,
  results: [{ type: 'comment.resolve', markId: 'mark_1' }],
  selection: null,
}

const requireAgentContextMock = vi.mocked(requireAgentContext)
const applyAgentEditsMock = vi.mocked(applyAgentEdits)
const applyAgentOpsMock = vi.mocked(applyAgentOps)
const createAgentFolderMock = vi.mocked(createAgentFolder)
const createAgentNoteMock = vi.mocked(createAgentNote)
const updateAgentPresenceMock = vi.mocked(updateAgentPresence)
const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

function request(path: string, init?: RequestInit) {
  return new Request(`https://classy.test${path}`, init)
}

function jsonRequest(path: string, body: unknown, headers?: HeadersInit) {
  return request(path, {
    body: JSON.stringify(body),
    headers: { ...headers, 'Content-Type': 'application/json' },
    method: 'POST',
  })
}

async function expectRequestIdJson(response: Response) {
  const body = await response.json()
  expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
  return body
}

describe('agent edit routes', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    consoleErrorSpy.mockImplementation(() => {})
    requireAgentContextMock.mockResolvedValue(agentContext)
    applyAgentEditsMock.mockResolvedValue(editResult as Awaited<ReturnType<typeof applyAgentEdits>>)
    applyAgentOpsMock.mockResolvedValue(opsResult as Awaited<ReturnType<typeof applyAgentOps>>)
    createAgentFolderMock.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000002',
      workspaceId: 'workspace_1',
      name: 'Untitled Folder',
      parentFolderId: null,
      deletedAt: null,
      deletedBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as Awaited<ReturnType<typeof createAgentFolder>>)
    createAgentNoteMock.mockResolvedValue({
      blocks: [{ markdown: '# Created', ordinalRef: 'b1', ref: 'blk_1', type: 'heading' }],
      markdown: '# Created',
      mutationBase: { generatedAt: '2026-01-01T00:00:00.000Z', revision: 1, token: 'rev-1' },
      note: { id: 'note_2', name: 'Created', parentFolderId: null, workspaceId: 'workspace_1' },
    } as Awaited<ReturnType<typeof createAgentNote>>)
    updateAgentPresenceMock.mockResolvedValue({ ok: true } as Awaited<ReturnType<typeof updateAgentPresence>>)
  })

  afterEach(() => {
    consoleErrorSpy.mockClear()
    vi.useRealTimers()
  })

  it('rejects unknown grants and supports full access', () => {
    expect(() => normalizeAgentRole('suggest')).toThrow('Invalid agent role')
    expect(normalizeAgentRole('full_access')).toBe('full_access')
  })

  it('applies edit operations and records completed presence for the caller instance', async () => {
    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits?return=minimal', {
        baseToken: 'rev-1',
        operations: [
          {
            block: { markdown: 'Updated' },
            op: 'replace_block',
            ref: 'block_1',
          },
        ],
      }, {
        authorization: 'Bearer clsy_agt_token',
        'X-Agent-Instance-Id': 'codex-local-1',
      }),
    })

    await expect(response.json()).resolves.toEqual(editResult)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Request-Id')).toMatch(/^req_[a-f0-9]{32}$/)
    expect(applyAgentEditsMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      baseToken: 'rev-1',
      dryRun: false,
      operations: [
        {
          block: { markdown: 'Updated' },
          op: 'replace_block',
          ref: 'block_1',
        },
      ],
      returnMinimal: true,
    })
    expect(updateAgentPresenceMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      instanceId: 'codex-local-1',
      selection: null,
      status: 'completed',
      summary: 'Applied edits',
    })
  })

  it('accepts ref-less inserts used to initialize empty notes', async () => {
    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits', {
        baseToken: 'rev-1',
        operations: [{
          op: 'insert_after',
          blocks: [{ markdown: '# pixelOS Company Home' }],
        }],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(editResult)
    expect(response.status).toBe(200)
    expect(applyAgentEditsMock).toHaveBeenCalledWith(agentContext, 'note_1', expect.objectContaining({
      operations: [{
        op: 'insert_after',
        blocks: [{ markdown: '# pixelOS Company Home' }],
      }],
    }))
  })

  it('creates notes through workspace-scoped agent credentials', async () => {
    const response = await notesHandlers.POST({
      request: jsonRequest('/api/agent/notes', {
        content: '# Created',
        parentFolderId: null,
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toMatchObject({
      markdown: '# Created',
      note: { id: 'note_2', name: 'Created' },
    })
    expect(response.status).toBe(201)
    expect(createAgentNoteMock).toHaveBeenCalledWith(agentContext, {
      content: '# Created',
      parentFolderId: null,
    })
  })

  it('creates folders through edit-scoped agent credentials', async () => {
    const response = await foldersHandlers.POST({
      request: jsonRequest('/api/agent/folders', {
        parentFolderId: null,
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toMatchObject({
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Untitled Folder',
      parentFolderId: null,
    })
    expect(response.status).toBe(201)
    expect(createAgentFolderMock).toHaveBeenCalledWith(agentContext, {
      parentFolderId: null,
    })
  })

  it('publishes the changed range once and leaves caret timing to the active room', async () => {
    vi.useFakeTimers()
    applyAgentEditsMock.mockResolvedValueOnce({
      ...editResult,
      selection: { anchor: 6, head: 13 },
    } as Awaited<ReturnType<typeof applyAgentEdits>>)

    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits', {
        baseToken: 'rev-1',
        operations: [
          {
            block: { markdown: 'Updated' },
            op: 'replace_block',
            ref: 'block_1',
          },
        ],
      }, {
        authorization: 'Bearer clsy_agt_token',
        'X-Agent-Instance-Id': 'codex-local-1',
      }),
    })

    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      selection: { anchor: 6, head: 13 },
    })
    expect(updateAgentPresenceMock).toHaveBeenCalledTimes(1)
    expect(updateAgentPresenceMock).toHaveBeenLastCalledWith(agentContext, 'note_1', {
      instanceId: 'codex-local-1',
      selection: { anchor: 6, head: 13 },
      status: 'completed',
      summary: 'Applied edits',
    })

    await vi.advanceTimersByTimeAsync(1_500)

    expect(updateAgentPresenceMock).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('does not update presence for edit dry-runs', async () => {
    applyAgentEditsMock.mockResolvedValueOnce({
      appliedCount: 1,
      mutationBase: { revision: 1, token: 'rev-1' },
      ok: true,
      revision: 1,
    } as Awaited<ReturnType<typeof applyAgentEdits>>)

    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits?dryRun=1', {
        baseToken: 'rev-1',
        operations: [
          {
            block: { markdown: 'Updated' },
            op: 'replace_block',
            ref: 'block_1',
          },
        ],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toMatchObject({ ok: true })
    expect(applyAgentEditsMock).toHaveBeenCalledWith(agentContext, 'note_1', expect.objectContaining({
      dryRun: true,
      returnMinimal: false,
    }))
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('treats validate=1 as an edit dry-run', async () => {
    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits?validate=1', {
        baseToken: 'rev-1',
        operations: [
          {
            block: { markdown: 'Updated' },
            op: 'replace_block',
            ref: 'block_1',
          },
        ],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(editResult)
    expect(applyAgentEditsMock).toHaveBeenCalledWith(agentContext, 'note_1', expect.objectContaining({
      dryRun: true,
    }))
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('rejects invalid edit payloads before mutation or presence services run', async () => {
    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits', {
        baseToken: '',
        operations: [],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(applyAgentEditsMock).not.toHaveBeenCalled()
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('wraps agent auth errors before edit payload validation', async () => {
    requireAgentContextMock.mockRejectedValueOnce(new ApiError(401, 'Agent token required'))

    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits', {}, { authorization: 'Bearer invalid' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(401)
    expect(body).toEqual({
      code: 'unauthorized',
      error: 'Agent token required',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(applyAgentEditsMock).not.toHaveBeenCalled()
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('preserves stale edit conflict responses without updating presence', async () => {
    applyAgentEditsMock.mockRejectedValueOnce(new ApiError(409, 'Base token is stale', undefined, 'stale_base'))

    const response = await editsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/edits', {
        baseToken: 'rev-1',
        operations: [
          {
            block: { markdown: 'Updated' },
            op: 'replace_block',
            ref: 'block_1',
          },
        ],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(409)
    expect(body).toEqual({
      code: 'stale_base',
      error: 'Base token is stale',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('applies agent ops and records comment presence for the caller instance', async () => {
    const response = await opsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/ops', {
        baseToken: 'rev-1',
        operations: [
          {
            markId: 'mark_1',
            type: 'comment.resolve',
          },
        ],
      }, {
        authorization: 'Bearer clsy_agt_token',
        'X-Agent-Instance-Id': 'codex-local-2',
      }),
    })

    await expect(response.json()).resolves.toEqual(opsResult)
    expect(response.status).toBe(200)
    expect(applyAgentOpsMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      baseToken: 'rev-1',
      operations: [
        {
          markId: 'mark_1',
          type: 'comment.resolve',
        },
      ],
    })
    expect(updateAgentPresenceMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      instanceId: 'codex-local-2',
      selection: null,
      status: 'completed',
      summary: 'Updated comments',
    })
  })

  it('does not fail ops responses when presence recording fails', async () => {
    updateAgentPresenceMock.mockRejectedValueOnce(new Error('presence unavailable'))

    const response = await opsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/ops', {
        baseToken: 'rev-1',
        operations: [
          {
            markId: 'mark_1',
            type: 'comment.resolve',
          },
        ],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(opsResult)
    expect(response.status).toBe(200)
    await vi.waitFor(() => {
      expect(consoleErrorSpy).toHaveBeenCalledWith('[agent-api] presence update failed', expect.objectContaining({
        agentId: 'agent_1',
        noteId: 'note_1',
      }))
    })
  })

  it('supports single-operation ops payloads and records rewrite presence', async () => {
    const response = await opsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/ops', {
        baseToken: 'rev-1',
        content: 'Rewritten',
        type: 'rewrite.apply',
      }, { authorization: 'Bearer clsy_agt_token' }),
    })

    await expect(response.json()).resolves.toEqual(opsResult)
    expect(applyAgentOpsMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      baseToken: 'rev-1',
      operations: [
        {
          content: 'Rewritten',
          type: 'rewrite.apply',
        },
      ],
    })
    expect(updateAgentPresenceMock).toHaveBeenCalledWith(agentContext, 'note_1', {
      instanceId: null,
      selection: null,
      status: 'completed',
      summary: 'Applied rewrite',
    })
  })

  it('rejects invalid ops payloads before mutation or presence services run', async () => {
    const response = await opsHandlers.POST({
      params: { noteId: 'note_1' },
      request: jsonRequest('/api/agent/notes/note_1/ops', {
        baseToken: 'rev-1',
        operations: [
          {
            markId: '',
            type: 'comment.resolve',
          },
        ],
      }, { authorization: 'Bearer clsy_agt_token' }),
    })
    const body = await expectRequestIdJson(response)

    expect(response.status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: 'Invalid request body',
      requestId: response.headers.get('X-Request-Id'),
    })
    expect(applyAgentOpsMock).not.toHaveBeenCalled()
    expect(updateAgentPresenceMock).not.toHaveBeenCalled()
  })

  it('trims the agent instance header and treats missing headers as null', () => {
    expect(agentInstanceId(request('/api/agent/notes/note_1/ops'))).toBeNull()
    expect(agentInstanceId(request('/api/agent/notes/note_1/ops', {
      headers: { 'X-Agent-Instance-Id': '  codex-local-3  ' },
    }))).toBe('codex-local-3')
  })
})
