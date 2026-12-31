// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNotePersistence } from '@/features/workspace/editor/use-note-persistence'
import { useRouteNote } from '@/features/workspace/editor/use-route-note'
import { prefetchNoteRoute } from '@/features/workspace/state/queries'
import { useWorkspaceVisit } from '@/features/workspace/state/use-workspace-visit'
import { openCollabSession, prepareCollabSession } from '@/lib/collab/api'
import { recoverNote } from '@/lib/collab/note-recovery'
import { HttpError } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import { OPTIMISTIC_NOTE_ID_PREFIX } from '@/lib/workspace/optimistic'
import type {
  FileAsset,
  Folder,
  Note,
  NoteMetadata,
  ResourcePermissions,
  WorkspaceData,
} from '@/lib/workspace/types'
import { pending } from '../pending'

const apiMocks = vi.hoisted(() => ({
  loadNote: vi.fn(),
}))

const functionMocks = vi.hoisted(() => ({
  recordWorkspaceVisit: vi.fn(),
}))

vi.mock('@/lib/workspace/api', () => apiMocks)
vi.mock('@/lib/workspace/functions', () => functionMocks)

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

describe('workspace navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.loadNote.mockResolvedValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('hides a cached note when a refreshed request reports revoked access', async () => {
    const current = note({ id: 'old' })
    const data = workspaceData({ files: [], folders: [], notes: [] })
    const queryClient = createQueryClient()
    queryClient.setQueryData(queryKeys.note(data.workspace.id, current.id), { ...current, content: 'stale' })
    apiMocks.loadNote.mockRejectedValue(new HttpError(403, 'No access'))
    const setExpandedFolders = vi.fn()
    const { result } = renderHook(() => useRouteNote({
      data, loading: false, noteId: current.id, setExpandedFolders, workspaceId: data.workspace.id,
    }), { wrapper: queryClientWrapper(queryClient) })
    await waitFor(() => expect(result.current.noteUnavailable).toBe(true))
    expect(result.current.routeNote).toBeNull()
  })

  it('applies fresh lock and move metadata even when the editing clock runs ahead', () => {
    const now = Date.now()
    const ahead = new Date(now + 300_000)
    const entry = note({ id: 'draft', updatedAt: new Date(now - 30_000).toISOString() })
    const data = workspaceData({ files: [], folders: [], notes: [entry] })
    const client = createQueryClient()
    const entries = queryKeys.workspaceEntries(entry.workspaceId)
    const key = queryKeys.note(entry.workspaceId, entry.id)
    client.setQueryData(entries, data)
    client.setQueryData(key, { ...entry, content: '# Draft' })
    const { result: persist } = renderHook(() => useNotePersistence(client, entry.workspaceId))
    vi.useFakeTimers({ now: ahead })
    try {
      persist.current(entry.id, '# Draft\n\nLocal text')
    } finally {
      vi.useRealTimers()
    }
    const newer = { ...entry, locked: true, parentFolderId: 'moved', updatedAt: new Date(now).toISOString(),
      permissions: { ...permissions, canEditContent: false } }
    const route = (data: WorkspaceData) => useRouteNote({
      data, loading: false, noteId: entry.id, workspaceId: entry.workspaceId, setExpandedFolders: vi.fn(),
    })
    const { result, rerender } = renderHook(route, {
      initialProps: client.getQueryData<WorkspaceData>(entries)!, wrapper: queryClientWrapper(client),
    })
    expect(result.current.routeNote?.updatedAt).toBe(ahead.toISOString())
    rerender({ ...data, notes: [{ ...entry, locked: true, updatedAt: new Date(now - 60_000).toISOString() }] })
    expect(result.current.routeNote?.locked).toBe(false)
    rerender({ ...data, notes: [newer] })
    expect(result.current.routeNote).toMatchObject({ ...newer, content: '# Draft\n\nLocal text' })
  })

  it.each([403, 503])('checks a cached open note as soon as it disappears from the tree (%i)', async status => {
    const current = note({ id: 'removed' })
    const data = workspaceData({ files: [], folders: [], notes: [current] })
    const queryClient = createQueryClient()
    const key = queryKeys.note(data.workspace.id, current.id)
    queryClient.setQueryData(key, { ...current, content: 'stale' })
    apiMocks.loadNote.mockRejectedValue(new HttpError(status, 'No access'))
    const setExpandedFolders = vi.fn()
    const { result, rerender } = renderHook((data: WorkspaceData) => useRouteNote({
      data, loading: false, noteId: current.id, setExpandedFolders, workspaceId: data.workspace.id,
    }), { wrapper: queryClientWrapper(queryClient), initialProps: data })
    expect(result.current.routeNote?.content).toBe('stale')
    rerender({ ...data, notes: [] })
    await waitFor(() => expect(apiMocks.loadNote).toHaveBeenCalledOnce())
    await waitFor(() => expect(result.current.routeNote).toBeNull())
    if (status === 403) await waitFor(() => expect(result.current.noteUnavailable).toBe(true))
    else await waitFor(() => expect(result.current.noteFailure).not.toBeNull())
    rerender({ ...data, notes: [] })
    expect(apiMocks.loadNote).toHaveBeenCalledOnce()
  })

  it.each([403, 404, 503])('distinguishes unavailable notes from retryable reads (%i)', async status => {
    const current = note({ id: 'note_current', name: 'Current' })
    const data = workspaceData({ files: [], folders: [], notes: [current] })
    const error = new HttpError(status, 'Read failed')
    apiMocks.loadNote.mockRejectedValueOnce(error).mockResolvedValue(current)
    const { result } = renderHook(
      () => useRouteNote({
        data,
        loading: false,
        noteId: current.id,
        setExpandedFolders: vi.fn(),
        workspaceId: data.workspace.id,
      }),
      { wrapper: queryClientWrapper(createQueryClient()) },
    )

    if (status !== 503) {
      await waitFor(() => expect(result.current.noteUnavailable).toBe(true))
      expect(result.current.noteFailure).toBeNull()
      return
    }
    await waitFor(() => expect(result.current.noteFailure?.error).toBe(error))
    expect(result.current.noteUnavailable).toBe(false)
    await act(async () => { await result.current.noteFailure?.refetch() })
    await waitFor(() => expect(result.current.routeNote?.id).toBe(current.id))
    expect(result.current.noteFailure).toBeNull()
  })

  it('marks the selected note active before router navigation commits', () => {
    const currentNote = note({ id: 'note_current', name: 'Current' })
    const nextNote = note({ id: 'note_next', name: 'Next' })
    const data = workspaceData({ files: [], folders: [], notes: [currentNote, nextNote] })
    const queryClient = createQueryClient()
    const onSelectNotePath = vi.fn()
    let expandedFolders: Record<string, boolean> = {}

    const { result } = renderHook(
      () => useRouteNote({
        data,
        loading: false,
        noteId: currentNote.id,
        onSelectNotePath,
        setExpandedFolders: (updater: SetStateAction<Record<string, boolean>>) => {
          expandedFolders = typeof updater === 'function' ? updater(expandedFolders) : updater
        },
        workspaceHandle: data.workspace.handle,
        workspaceId: data.workspace.id,
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )

    expect(result.current.activeNoteId).toBe(currentNote.id)

    act(() => {
      result.current.selectNote(nextNote.id)
    })

    expect(result.current.activeNoteId).toBe(nextNote.id)
    expect(onSelectNotePath).toHaveBeenCalledWith(nextNote.id)
  })

  it('keeps the selected note pending while the route still points at the previous note', () => {
    const currentNote = note({ id: 'note_current', name: 'Current' })
    const nextNote = note({ id: 'note_next', name: 'Next' })
    const data = workspaceData({ files: [], folders: [], notes: [currentNote, nextNote] })
    const queryClient = createQueryClient()
    let expandedFolders: Record<string, boolean> = {}

    const { result, rerender } = renderHook(
      ({ noteId }) => useRouteNote({
        data,
        loading: false,
        noteId,
        onSelectNotePath: vi.fn(),
        setExpandedFolders: (updater: SetStateAction<Record<string, boolean>>) => {
          expandedFolders = typeof updater === 'function' ? updater(expandedFolders) : updater
        },
        workspaceHandle: data.workspace.handle,
        workspaceId: data.workspace.id,
      }),
      {
        initialProps: { noteId: currentNote.id },
        wrapper: queryClientWrapper(queryClient),
      },
    )

    act(() => {
      result.current.selectNote(nextNote.id)
    })
    rerender({ noteId: currentNote.id })

    expect(result.current.activeNoteId).toBe(nextNote.id)
    expect(result.current.noteUnavailable).toBe(false)
  })

  it('drops a pending selection when a different route wins', () => {
    const notes = ['one', 'two', 'three'].map(id => note({ id }))
    const data = workspaceData({ files: [], folders: [], notes })
    const client = createQueryClient()
    for (const row of notes) client.setQueryData(queryKeys.note(data.workspace.id, row.id), { ...row, content: row.id })
    const { result, rerender } = renderHook(
      (noteId: string) => useRouteNote({
        data, loading: false, noteId, onSelectNotePath: vi.fn(), setExpandedFolders: vi.fn(),
      }),
      { wrapper: queryClientWrapper(client), initialProps: 'one' },
    )
    act(() => result.current.selectNote('two'))
    rerender('three')
    expect(result.current.activeNoteId).toBe('three')
    expect(result.current.routeNote?.content).toBe('three')
  })

  it('returns to the current route if navigation is canceled without a route change', async () => {
    const notes = ['one', 'two'].map(id => note({ id }))
    const data = workspaceData({ files: [], folders: [], notes })
    const client = createQueryClient()
    client.setQueryData(queryKeys.note(data.workspace.id, 'one'), { ...notes[0], content: 'body' })
    let cancel!: () => void
    const navigation = new Promise<void>(resolve => { cancel = resolve })
    const { result } = renderHook(() => useRouteNote({
      data, loading: false, noteId: 'one', onSelectNotePath: () => navigation, setExpandedFolders: vi.fn(),
    }), { wrapper: queryClientWrapper(client) })
    act(() => result.current.selectNote('two'))
    expect(result.current.activeNoteId).toBe('two')
    await act(async () => cancel())
    expect(result.current.activeNoteId).toBe('one')
  })

  it('uses cached route note data instead of showing a loading state', () => {
    const routeNote = note({ id: 'note_cached', name: 'Cached' })
    const data = workspaceData({ files: [], folders: [], notes: [routeNote] })
    const queryClient = createQueryClient()
    const cachedNote: Note = {
      ...routeNote,
      content: '# Cached note',
    }
    queryClient.setQueryData(queryKeys.note(data.workspace.id, routeNote.id), cachedNote)

    const { result } = renderHook(
      () => useRouteNote({
        data,
        loading: false,
        noteId: routeNote.id,
        onSelectNotePath: vi.fn(),
        setExpandedFolders: vi.fn(),
        workspaceHandle: data.workspace.handle,
        workspaceId: data.workspace.id,
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )

    expect(result.current.routeNoteLoading).toBe(false)
    expect(result.current.routeNote).toEqual(cachedNote)
  })

  it('does not request server data for optimistic note routes', () => {
    const optimisticNoteId = `${OPTIMISTIC_NOTE_ID_PREFIX}note_new`
    const optimisticNote = note({ id: optimisticNoteId, name: 'Untitled' })
    const data = workspaceData({ files: [], folders: [], notes: [optimisticNote] })
    const queryClient = createQueryClient()
    const cachedNote: Note = {
      ...optimisticNote,
      content: '',
    }
    queryClient.setQueryData(queryKeys.note(data.workspace.id, optimisticNoteId), cachedNote)

    const { result } = renderHook(
      () => useRouteNote({
        data,
        loading: false,
        noteId: optimisticNoteId,
        onSelectNotePath: vi.fn(),
        setExpandedFolders: vi.fn(),
        workspaceHandle: data.workspace.handle,
        workspaceId: data.workspace.id,
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )

    expect(apiMocks.loadNote).not.toHaveBeenCalled()
    expect(result.current.routeNoteLoading).toBe(false)
    expect(result.current.noteUnavailable).toBe(false)
    expect(result.current.routeNote).toEqual(cachedNote)
  })

  it('records route visits after a debounce instead of during render', () => {
    vi.useFakeTimers()
    functionMocks.recordWorkspaceVisit.mockResolvedValue(undefined)

    const { rerender } = renderHook(
      ({ noteId }) => useWorkspaceVisit({
        noteId,
        workspaceId: 'workspace_1',
      }),
      {
        initialProps: { noteId: 'note_1' },
      },
    )

    expect(functionMocks.recordWorkspaceVisit).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(functionMocks.recordWorkspaceVisit).not.toHaveBeenCalled()

    rerender({ noteId: 'note_2' })

    act(() => {
      vi.advanceTimersByTime(300)
    })

    expect(functionMocks.recordWorkspaceVisit).toHaveBeenCalledTimes(1)
    expect(functionMocks.recordWorkspaceVisit).toHaveBeenCalledWith({
      data: {
        resourceId: 'note_2',
        resourceType: 'note',
        workspaceId: 'workspace_1',
      },
    })
  })
})

describe('opening a note', () => {
  const current = { ...note({ id: 'target' }), content: 'draft' }
  const { id, workspaceId } = current
  const key = queryKeys.collabSession(id)
  const client = createQueryClient()
  const request = vi.fn()
  const signal = new AbortController().signal
  const session = { locked: false, user: { id: 'author' }, token: 'first', initialState: '' }
  const open = () => openCollabSession(client, current, 'author', signal)

  beforeEach(() => {
    vi.stubGlobal('fetch', request)
    request.mockImplementation(async () => Response.json(session))
  })

  afterEach(() => {
    client.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    request.mockReset()
  })

  it('starts the editor request alongside a cold note, with a single handoff to the editor', async () => {
    for (const key of [queryKeys.workspaceView(workspaceId), queryKeys.workspaceEntries(workspaceId), queryKeys.workspaces()]) {
      client.setQueryData(key, {})
    }
    apiMocks.loadNote.mockResolvedValue(current)
    apiMocks.loadNote.mockClear()
    prefetchNoteRoute(client, workspaceId, id, 'author')
    expect(apiMocks.loadNote).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledWith('/api/collab/target/session', expect.objectContaining({
      headers: { 'X-Classy-Account': 'author' },
    }))
    await expect(open()).resolves.toEqual(session)
    expect(request).toHaveBeenCalledOnce()
    expect(client.getQueryState(key)).toBeUndefined()
    prefetchNoteRoute(client, workspaceId, id, 'author')
    prefetchNoteRoute(client, workspaceId, OPTIMISTIC_NOTE_ID_PREFIX + 'new', 'author')
    expect(request).toHaveBeenCalledOnce()
    await open()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('discards a session invalidated during a slow response and rechecks access', async () => {
    const response = pending<Response>()
    request.mockReturnValueOnce(response.promise)
    void prepareCollabSession(client, id, 'author')
    const result = open()
    client.removeQueries({ queryKey: key })
    request.mockResolvedValueOnce(Response.json({}, { status: 403 }))
    response.resolve(Response.json(session))
    await expect(result).rejects.toMatchObject({ status: 403 })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['account', 'lock', 'age'])('rechecks an opening session after a change in %s', async reason => {
    vi.useFakeTimers()
    await prepareCollabSession(client, id, 'author')
    if (reason === 'age') vi.setSystemTime(Date.now() + 4000)
    const nextUser = reason === 'account' ? 'other' : 'author'
    const next = { ...current, locked: reason === 'lock' }
    const updated = { ...session, locked: next.locked, user: { id: nextUser }, token: 'next' }
    request.mockResolvedValueOnce(Response.json(updated))
    await expect(openCollabSession(client, next, nextUser, signal)).resolves.toEqual(updated)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('waits for an outstanding lock change before requesting a fresh session', async () => {
    const write = pending<void>()
    const openSession = vi.fn()
    const result = recoverNote({
      note: current, userId: 'author', signal, review: vi.fn(), recheck: () => write.promise, openSession,
    })
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(Response.json({}, { status: 403 }))
    write.resolve()
    await expect(result).resolves.toEqual({ kind: 'locked', reason: 'denied' })
    expect(openSession).not.toHaveBeenCalled()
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

function workspaceData({
  files,
  folders,
  notes,
}: {
  files: Array<FileAsset>
  folders: Array<Folder>
  notes: Array<NoteMetadata>
}): WorkspaceData {
  const now = '2026-06-20T00:00:00.000Z'
  return {
    files,
    folders,
    notes,
    permissions: {
      canCreateRootEntries: true,
      canManageWorkspace: true,
      canUseTrash: true,
      membershipRole: 'owner',
    },
    workspace: {
      config: {},
      createdAt: now,
      createdByUserId: 'user_1',
      default: true,
      handle: 'hunvreus',
      id: 'workspace_1',
      image: null,
      name: 'Classy',
      updatedAt: now,
    },
  }
}

function note(input: Partial<NoteMetadata> & Pick<NoteMetadata, 'id'>): NoteMetadata {
  const { id, ...overrides } = input
  return {
    createdAt: '2026-06-20T00:00:00.000Z',
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    id,
    locked: false,
    name: id,
    parentFolderId: null,
    permissions,
    updatedAt: '2026-06-20T00:00:00.000Z',
    workspaceId: 'workspace_1',
    ...overrides,
  }
}
