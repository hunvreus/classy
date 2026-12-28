// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useWorkspaceTrash } from '@/features/workspace/trash'
import { queryKeys } from '@/lib/query'
import type { Note, ResourcePermissions, TrashItem } from '@/lib/workspace/types'

const apiMocks = vi.hoisted(() => ({
  loadWorkspaceEntries: vi.fn(),
  loadWorkspaceTrash: vi.fn(),
  permanentlyDeleteFolder: vi.fn(),
  permanentlyDeleteNote: vi.fn(),
  permanentlyDeleteWorkspaceFile: vi.fn(),
  restoreFolder: vi.fn(),
  restoreNote: vi.fn(),
  restoreWorkspaceFile: vi.fn(),
}))

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}))

vi.mock('@/lib/workspace/api', () => apiMocks)
vi.mock('sonner', () => ({ toast: toastMocks }))

describe('useWorkspaceTrash', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('updates the current route note after restoring it from the deleted-note banner', async () => {
    const deletedNote = note({
      content: '# Deleted',
      deletedAt: '2026-07-05T08:00:00.000Z',
      deletedBy: 'user_1',
      id: 'note_1',
      name: 'Deleted',
    })
    const restoredNote = {
      ...deletedNote,
      deletedAt: null,
      deletedBy: null,
      updatedAt: '2026-07-05T08:01:00.000Z',
    } satisfies Note
    const item: TrashItem = {
      deletedAt: deletedNote.deletedAt ?? '',
      id: deletedNote.id,
      kind: 'note',
      name: deletedNote.name,
      path: '',
      preview: deletedNote.content,
    }
    const queryClient = createQueryClient()
    queryClient.setQueryData(queryKeys.note('workspace_1', deletedNote.id), deletedNote)
    apiMocks.restoreNote.mockResolvedValueOnce(restoredNote)
    const setRouteNote = vi.fn()

    const { result } = renderHook(
      () => useWorkspaceTrash({
        enabled: false,
        fallbackNoteId: null,
        routeNoteId: deletedNote.id,
        setRouteNote,
        workspaceId: 'workspace_1',
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )

    await act(async () => {
      await result.current.restore(item)
    })

    expect(queryClient.getQueryData(queryKeys.note('workspace_1', deletedNote.id))).toEqual(restoredNote)
    expect(setRouteNote).toHaveBeenCalledWith(restoredNote)
    expect(apiMocks.loadWorkspaceEntries).not.toHaveBeenCalled()
  })

  it.each(['restore', 'permanentlyDelete'] as const)('keeps a successful %s when refresh fails', async action => {
    const item: TrashItem = { kind: 'file', id: 'asset', name: 'Photo', path: '', preview: '', deletedAt: 'today' }
    const client = createQueryClient()
    apiMocks.loadWorkspaceTrash.mockResolvedValueOnce({ items: [item] }).mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useWorkspaceTrash({
      enabled: true, workspaceId: 'demo', fallbackNoteId: null,
    }), { wrapper: queryClientWrapper(client) })
    await waitFor(() => expect(result.current.items).toEqual([item]))
    await act(async () => { await result.current[action](item) })
    await waitFor(() => expect(result.current.read.isError).toBe(true))
    expect(result.current.items).toEqual([])
    expect(apiMocks.loadWorkspaceTrash).toHaveBeenCalledTimes(2)
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
  })

  it('navigates away after permanently deleting the current route note', async () => {
    const deletedNote = note({
      content: '# Deleted',
      deletedAt: '2026-07-05T08:00:00.000Z',
      deletedBy: 'user_1',
      id: 'note_1',
      name: 'Deleted',
    })
    const fallbackNote = note({
      id: 'note_2',
      name: 'Fallback',
    })
    const item: TrashItem = {
      deletedAt: deletedNote.deletedAt ?? '',
      id: deletedNote.id,
      kind: 'note',
      name: deletedNote.name,
      path: '',
      preview: deletedNote.content,
    }
    const queryClient = createQueryClient()
    const onSelectNotePath = vi.fn()
    queryClient.setQueryData(queryKeys.note('workspace_1', deletedNote.id), deletedNote)
    apiMocks.permanentlyDeleteNote.mockResolvedValueOnce(undefined)

    const { result } = renderHook(
      () => useWorkspaceTrash({
        enabled: false,
        fallbackNoteId: fallbackNote.id,
        onSelectNotePath,
        routeNoteId: deletedNote.id,
        workspaceId: 'workspace_1',
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )

    await act(async () => {
      await result.current.permanentlyDelete(item)
    })

    expect(apiMocks.permanentlyDeleteNote).toHaveBeenCalledWith('workspace_1', deletedNote.id)
    expect(onSelectNotePath).toHaveBeenCalledWith(fallbackNote.id, { replace: true })
    expect(queryClient.getQueryData(queryKeys.note('workspace_1', deletedNote.id))).toBeUndefined()
  })
})

function queryClientWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  })
}

const permissions: ResourcePermissions = {
  canComment: true,
  canCreateChildren: true,
  canDelete: true,
  canDuplicate: true,
  canEditContent: true,
  canFavorite: true,
  canLock: true,
  canMove: true,
  canRename: true,
  canShare: true,
}

function note(input: Partial<Note> & Pick<Note, 'id'>): Note {
  const { id, ...overrides } = input
  return {
    content: '',
    createdAt: '2026-07-05T08:00:00.000Z',
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    id,
    locked: false,
    name: input.id,
    parentFolderId: null,
    permissions,
    updatedAt: '2026-07-05T08:00:00.000Z',
    workspaceId: 'workspace_1',
    ...overrides,
  }
}
