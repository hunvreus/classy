// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode, SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pending } from "../pending";
import { dispatchBrowserUserEvent } from "@/lib/user/events";
import { useAppEvents } from "@/hooks/use-app-events";
import { useWorkspaceTree } from "@/features/workspace/state/use-tree";
import { useNotePersistence } from "@/features/workspace/editor/use-note-persistence";
import { useWorkspaceActions } from "@/features/workspace/state/use-actions";
import { queryKeys } from "@/lib/query";
import { workspaceLinkTargets } from "@/features/workspace/page/content-model";
import { buildFolderPath, folderPathLookup } from "@/lib/workspace/display";
import { isOptimisticNoteId } from "@/lib/workspace/optimistic";
import type {
  FileAsset,
  Folder,
  Note,
  NoteMetadata,
  ResourcePermissions,
  WorkspaceData,
} from "@/lib/workspace/types";

const apiMocks = vi.hoisted(() => ({
  createFolder: vi.fn(),
  createNote: vi.fn(),
  deleteFolder: vi.fn(),
  deleteNote: vi.fn(),
  deleteWorkspaceFile: vi.fn(),
  duplicateNote: vi.fn(),
  loadNote: vi.fn(),
  loadWorkspaceEntries: vi.fn(),
  loadWorkspaceById: vi.fn(),
  listWorkspaces: vi.fn(),
  moveFile: vi.fn(),
  moveFolder: vi.fn(),
  moveNote: vi.fn(),
  renameFile: vi.fn(),
  renameFolder: vi.fn(),
  restoreFolder: vi.fn(),
  restoreNote: vi.fn(),
  restoreWorkspaceFile: vi.fn(),
  updateFileFavorite: vi.fn(),
  updateFolderFavorite: vi.fn(),
  updateNoteFavorite: vi.fn(),
  updateNoteLock: vi.fn(),
}));

const exportMocks = vi.hoisted(() => ({
  createWorkspaceExport: vi.fn(),
  listUserExports: vi.fn(),
}));
vi.mock("@/lib/exports/api", () => exportMocks);

const toastMocks = vi.hoisted(() => ({
  loading: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("@/hooks/use-app-events", () => ({ useAppEvents: vi.fn() }));
vi.mock("@/lib/workspace/api", () => apiMocks);
vi.mock("sonner", () => ({ toast: toastMocks }));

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
};

describe("useWorkspaceActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('publishes the first edit and title changes without rewriting the workspace for each keystroke', () => {
    const client = new QueryClient()
    const first = note({ id: 'first', name: 'Start' })
    const sibling = note({ id: 'second', name: 'Draft' })
    const data = workspaceData({ folders: [folder({ id: 'folder', name: 'Draft 1' })], notes: [first, sibling], files: [] })
    seedWorkspaceCache(client, data)
    const key = queryKeys.note(first.workspaceId, first.id)
    const entries = queryKeys.workspaceEntries(first.workspaceId)
    const view = queryKeys.workspaceView(first.workspaceId)
    const before = client.getQueryState(view)
    client.setQueryData(key, { ...first, content: '# Start' })
    client.setQueryData(queryKeys.collabSession(first.id), { initialState: 'stale' })
    const { result } = renderHook(() => useNotePersistence(client, first.workspaceId))
    const edit = (body: string) => result.current(first.id, body)

    edit('# Start\n\nA')
    const promoted = client.getQueryState(entries)
    expect(client.getQueryData<WorkspaceData>(entries)?.notes[0].updatedAt).not.toBe(first.updatedAt)
    expect(client.getQueryState(queryKeys.collabSession(first.id))).toBeUndefined()
    edit('# Start\n\nAB')
    expect(client.getQueryState(entries)).toBe(promoted)
    expect(client.getQueryData(key)).toMatchObject({ content: '# Start\n\nAB' })

    edit('# Draft')
    const renamed = client.getQueryState(entries)
    expect(client.getQueryData<WorkspaceData>(entries)?.notes[0].name).toBe('Draft 2')
    edit('# Draft\n\nEdit')
    expect(client.getQueryState(entries)).toBe(renamed)
    expect(client.getQueryData(key)).toMatchObject({ name: 'Draft 2', content: '# Draft\n\nEdit' })
    expect(client.getQueryState(view)).toBe(before)

    // A sibling moved away and a lock arrived since the last local edit.
    client.setQueryData(entries, { ...data, notes: [{ ...first, locked: true }] })
    edit('# Draft\n\nRemote edit')
    expect(client.getQueryData<WorkspaceData>(entries)?.notes[0]).toMatchObject({ name: 'Draft', locked: true })
    client.removeQueries({ queryKey: entries })
    edit('# After removal')
    expect(client.getQueryData(entries)).toBeUndefined()
  })

  it('renders each folder at most once for cyclic imports', () => {
    const a = folder({ id: 'a', name: 'Root', parentFolderId: 'b' })
    const b = folder({ id: 'b', name: 'Sub', parentFolderId: 'a' })
    expect(buildFolderPath('b', [a, b])).toBe('Root/Sub')
    const path = folderPathLookup([a, b])
    expect(path('b')).toBe('Root/Sub')
    expect(path('a')).toBe('Sub/Root')
    expect(path('b')).toBe('Root/Sub')
  })

  it('lists visible note paths and ready files once, including incomplete folder ancestry', () => {
    const data = workspaceData({
      folders: [folder({ id: 'root', parentFolderId: 'hidden' }), folder({ id: 'sub', parentFolderId: 'root' })],
      notes: [note({ id: 'first', parentFolderId: 'sub' }), note({ id: 'second', parentFolderId: 'sub' }), note({ id: 'index' })],
      files: [file({ id: 'pdf', path: 'root/attachment.pdf', state: 'ready' }), file({ id: 'waiting', state: 'uploading' })],
    })
    const first = workspaceLinkTargets(data)
    expect(first.map(({ id, path, description }) => [id, path, description])).toEqual([
      ['first', 'root/sub', 'root/sub'],
      ['second', 'root/sub', 'root/sub'],
      ['index', '', ''],
      ['pdf', 'root/attachment.pdf', 'root'],
    ])
    const moved = workspaceLinkTargets({ ...data, folders: [folder({ id: 'sub', name: 'moved' })] })
    expect(moved[0].path).toBe('moved')
    expect(first[0].path).toBe('root/sub')
  })

  function workspaceWithNotes(...ids: string[]) {
    const notes = ids.map(id => note({ id }))
    const data = workspaceData({ files: [], folders: [], notes })
    const workspaceId = data.workspace.id
    const client = createQueryClient()
    client.setDefaultOptions({ queries: { staleTime: Infinity, retry: false } })
    seedWorkspaceCache(client, data)
    apiMocks.loadWorkspaceById.mockResolvedValue({ workspace: data.workspace, permissions: data.permissions })
    apiMocks.loadWorkspaceEntries.mockResolvedValue({ files: [], folders: [], notes })
    const onSelectNotePath = vi.fn()
    const { result } = renderHook(() => {
      const tree = useWorkspaceTree({ workspaceId, noteId: notes[0].id })
      return useWorkspaceActions({
        ...tree, activeNoteId: notes[0].id, routeNote: null, onSelectNotePath,
      })
    }, { wrapper: queryClientWrapper(client) })
    const event = (type: string) => vi.mocked(useAppEvents).mock.lastCall?.[0]?.onWorkspaceEvent?.(
      JSON.stringify({ type, workspaceId, noteId: notes[0].id }),
    )
    return { client, result, notes, workspaceId, event, onSelectNotePath }
  }

  it('protects both optimistic edits until overlapping writes finish, then reconciles with the server', async () => {
    const { result, client, workspaceId, notes, event } = workspaceWithNotes('one', 'two')
    const key = queryKeys.workspaceEntries(workspaceId)
    const finish: Array<() => void> = []
    apiMocks.updateNoteFavorite.mockImplementation((_workspaceId, id) => new Promise(resolve => {
      finish.push(() => resolve({ id, favorite: true }))
    }))
    const writes: Promise<void>[] = []
    await act(async () => {
      for (const row of notes) writes.push(result.current.toggleNoteFavorite(row))
    })
    await act(async () => { event('entries.invalidate') })
    await act(async () => { finish[0](); await writes[0] })
    const interim = client.getQueryData(key)
    apiMocks.loadWorkspaceEntries.mockResolvedValue({
      notes: notes.map(row => ({ ...row, favorite: true, name: 'Synced' })), files: [], folders: [],
    })
    await act(async () => { finish[1](); await writes[1] })
    expect(interim).toMatchObject({ notes: [{ favorite: true }, { favorite: true }] })
    await waitFor(() => expect(client.getQueryData(key)).toMatchObject({ notes: [{ name: 'Synced' }, { name: 'Synced' }] }))
  })

  it('does not navigate to the workspace landing page before trashing the final note commits', async () => {
    const { result, notes, onSelectNotePath } = workspaceWithNotes('last')
    let finish!: () => void
    apiMocks.deleteNote.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ...notes[0], deletedAt: new Date().toISOString() })
    }))
    let pending!: Promise<void>
    await act(async () => { pending = result.current.removeNote(notes[0]) })
    const navigatedEarly = onSelectNotePath.mock.calls.length
    apiMocks.loadWorkspaceEntries.mockResolvedValue({ files: [], folders: [], notes: [] })
    await act(async () => { finish(); await pending })
    expect(navigatedEarly).toBe(0)
    expect(onSelectNotePath).toHaveBeenCalledExactlyOnceWith(null, { replace: true })
  })

  it.each(['reconnect', 'entries.invalidate', 'activity.invalidate'])('keeps the current Yjs body during %s', async type => {
    const { client, event, workspaceId } = workspaceWithNotes('one', 'two')
    const active = queryKeys.note(workspaceId, 'one')
    const other = queryKeys.note(workspaceId, 'two')
    client.setQueryData(active, { content: 'live' })
    client.setQueryData(other, { content: 'previous' })
    await act(async () => {
      if (type === 'reconnect') vi.mocked(useAppEvents).mock.lastCall?.[0]?.onReconnect?.()
      else event(type)
    })
    expect(client.getQueryState(active)?.isInvalidated).toBe(false)
    expect(client.getQueryState(other)?.isInvalidated).toBe(type === 'reconnect')
  })

  it('opens the current workspace while the list of other workspaces is still loading', async () => {
    const client = createQueryClient()
    const data = workspaceData({ files: [], folders: [], notes: [note({ id: 'selected' })] })
    seedWorkspaceCache(client, data)
    const list = pending<{ workspaces: [] }>()
    const fetching = client.prefetchQuery({ queryKey: queryKeys.workspaces(), queryFn: () => list.promise })
    const { result } = renderHook(
      () => useWorkspaceTree({ workspaceId: data.workspace.id, noteId: 'selected' }),
      { wrapper: queryClientWrapper(client) },
    )
    expect(result.current.loading).toBe(false)
    expect(result.current.data?.notes).toEqual(data.notes)
    list.resolve({ workspaces: [] })
    await fetching
  })

  it("preserves each workspace's expanded folders when switching between cached trees", () => {
    const client = createQueryClient()
    client.setDefaultOptions({ queries: { staleTime: Infinity } })
    for (const id of ["one", "two"]) {
      const data = workspaceData({ files: [], folders: [folder({ id })], notes: [] })
      data.workspace.id = id
      seedWorkspaceCache(client, data)
      localStorage.setItem("classy-expanded-folders:" + id, JSON.stringify({ [id]: true }))
    }
    const { result, rerender } = renderHook(
      (workspaceId: string) => useWorkspaceTree({ workspaceId }),
      { wrapper: queryClientWrapper(client), initialProps: "one" },
    )
    expect(result.current.expandedFolders).toEqual({ one: true })
    rerender("two")
    expect(result.current.expandedFolders).toEqual({ two: true })
    rerender("one")
    expect(result.current.expandedFolders).toEqual({ one: true })
    localStorage.clear()
  })

  function renameActions() {
    const image = file({ id: 'image', name: 'Page.v1.png' })
    const parent = folder({ id: 'parent' })
    const data = workspaceData({ files: [image], folders: [parent], notes: [] })
    const queryClient = createQueryClient()
    seedWorkspaceCache(queryClient, data)
    const { result } = renderHook(() => useWorkspaceActions({
      data, activeNoteId: null, routeNote: null, expandedFolders: {},
      setData: vi.fn(), setExpandedFolders: vi.fn(),
    }), { wrapper: queryClientWrapper(queryClient) })
    return { result, image, parent }
  }

  it('renames just the basename and keeps rejected folder edits inline', async () => {
    const { result, image, parent } = renameActions()
    act(() => result.current.fileRename.start(image, 'favorites'))
    expect(result.current.fileRename.session).toMatchObject({ draft: 'Page.v1', extension: '.png', treeId: 'favorites' })
    act(() => result.current.fileRename.setDraft('  '))
    await act(() => result.current.fileRename.submit())
    expect(result.current.fileRename.session?.error).toBe('File name is required.')
    expect(apiMocks.renameFile).not.toHaveBeenCalled()
    apiMocks.renameFile.mockResolvedValueOnce({ ...image, name: 'Next.png', path: 'Next.png' })
    act(() => result.current.fileRename.setDraft('  Next  '))
    await act(() => result.current.fileRename.submit())
    expect(apiMocks.renameFile).toHaveBeenCalledWith(image.workspaceId, image.id, 'Next')
    expect(result.current.fileRename.session).toBeNull()

    apiMocks.renameFolder.mockRejectedValueOnce(new Error('Name taken'))
    act(() => result.current.folderRename.start(parent))
    act(() => result.current.folderRename.setDraft('Archive'))
    await act(() => result.current.folderRename.submit())
    expect(result.current.folderRename.session).toMatchObject({ error: 'Name taken', saving: false, draft: 'Archive' })
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it.each(['resolve', 'reject'])('preserves a reopened rename when an earlier save finishes with %s', async outcome => {
    const { result, image } = renameActions()
    const request = pending<FileAsset>()
    apiMocks.renameFile.mockReturnValueOnce(request.promise)
    act(() => result.current.fileRename.start(image))
    act(() => result.current.fileRename.setDraft('First'))
    let saved!: Promise<boolean>
    act(() => { saved = result.current.fileRename.submit() })
    await waitFor(() => expect(apiMocks.renameFile).toHaveBeenCalled())
    act(() => result.current.fileRename.start(image))
    act(() => result.current.fileRename.setDraft('Second'))
    await act(async () => {
      if (outcome === 'resolve') request.resolve({ ...image, name: 'First.png' })
      else request.reject(new Error('Name taken'))
      await saved
    })
    expect(result.current.fileRename.session).toMatchObject({ draft: 'Second', saving: false, error: null })
  })

  function actionsForNote(onCreatedNoteReady?: (id: string) => void) {
    const item = note({ id: "old" })
    const data = workspaceData({ files: [], folders: [folder({ id: "new" })], notes: [item] })
    const queryClient = createQueryClient()
    seedWorkspaceCache(queryClient, data)
    const key = queryKeys.note(item.workspaceId, item.id)
    queryClient.setQueryData(key, { ...item, content: "unsynced edits" })
    const search = queryKeys.search(item.workspaceId, "old")
    queryClient.setQueryData(search, [item])
    const { result } = renderHook(
      () => useWorkspaceActions({
        data, activeNoteId: null, routeNote: null, expandedFolders: {}, onCreatedNoteReady,
        setData: vi.fn(), setExpandedFolders: vi.fn(),
      }),
      { wrapper: queryClientWrapper(queryClient) },
    )
    return { result, queryClient, item, key, search }
  }

  it.each([false, true])('respects a focus change during the create request (moved: %s)', async moved => {
    const request = vi.fn()
    const { result } = actionsForNote(request)
    const trigger = document.body.appendChild(document.createElement('button'))
    const other = document.body.appendChild(document.createElement('button'))
    try {
      trigger.focus()
      apiMocks.createNote.mockImplementationOnce(async () => {
        if (moved) other.focus()
        return { ...note({ id: 'created' }), content: '' }
      })
      await act(() => result.current.addNote(null))
      expect(apiMocks.createNote).toHaveBeenCalled()
      expect(request).toHaveBeenCalledTimes(moved ? 0 : 1)
    } finally {
      trigger.remove()
      other.remove()
    }
  })

  it("updates the correct note when a sidebar action returns old content", async () => {
    const { result, queryClient, item, key, search } = actionsForNote()
    apiMocks.moveNote.mockResolvedValueOnce({ ...item, content: "server", parentFolderId: "new" })
    await act(() => result.current.dropItem({ type: "note", id: item.id }, "new"))
    expect(queryClient.getQueryData(key)).toMatchObject({ parentFolderId: "new", content: "unsynced edits" })
    expect(queryClient.getQueryState(search)?.isInvalidated).toBe(true)
    apiMocks.updateNoteFavorite.mockResolvedValueOnce({ ...item, content: "server", favorite: true })
    await act(() => result.current.toggleNoteFavorite(item))
    expect(queryClient.getQueryData(key)).toMatchObject({ parentFolderId: "new", favorite: true, content: "unsynced edits" })
  })

  it('retains a newer move dialog while a previous move completes', async () => {
    const { result, item } = actionsForNote()
    const request = pending<NoteMetadata>()
    apiMocks.moveNote.mockReturnValueOnce(request.promise)
    act(() => result.current.openMoveDialogForNote(item))
    act(() => result.current.setMoveParentFolderId('new'))
    let saved!: Promise<void>
    act(() => { saved = result.current.submitMoveDialog() })
    expect(result.current.moving).toBe(true)
    act(() => result.current.closeMoveDialog())
    act(() => result.current.openMoveDialogForFolder(folder({ id: 'other' })))
    await act(async () => {
      request.resolve({ ...item, parentFolderId: 'new' })
      await saved
    })
    expect(result.current.moveTarget).toEqual({ type: 'folder', id: 'other' })
    expect(result.current.moving).toBe(false)
  })

  it('checks an export immediately and keeps listening after a temporary status failure', async () => {
    vi.useFakeTimers()
    try {
      const { result, item } = actionsForNote()
      const job = { id: 'job', name: 'Archive' }
      exportMocks.createWorkspaceExport.mockResolvedValueOnce(job)
      exportMocks.listUserExports.mockRejectedValueOnce(new Error('Disconnected'))
        .mockResolvedValueOnce({ exports: [{ export: { ...job, status: 'done' } }] })
      act(() => result.current.openDownloadDialogForNote(item))
      const target = result.current.downloadTarget!
      await act(() => result.current.submitDownload({ format: 'markdown', includeFiles: true, target }))
      expect(exportMocks.listUserExports).toHaveBeenCalledOnce()
      expect(result.current.downloadTarget).toBeNull()
      const notify = () => dispatchBrowserUserEvent(JSON.stringify({ type: 'exports.invalidate', userId: 'user' }))
      notify()
      await vi.advanceTimersByTimeAsync(0)
      expect(toastMocks.success).toHaveBeenCalledOnce()
      notify()
      await vi.advanceTimersByTimeAsync(300_000)
      expect(exportMocks.listUserExports).toHaveBeenCalledTimes(2)
      expect(toastMocks.error).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(["drop", "dialog"])("reports a failed move once from %s", async origin => {
    const { result, item } = actionsForNote()
    apiMocks.moveNote.mockRejectedValueOnce(new Error("Move failed"))
    if (origin === "drop") {
      await act(() => result.current.dropItem({ type: "note", id: item.id }, "new"))
    } else {
      act(() => result.current.openMoveDialogForNote(item))
      await act(() => result.current.submitMoveDialog())
      expect(result.current.moveTarget).toMatchObject({ id: item.id })
    }
    expect(toastMocks.error).toHaveBeenCalledTimes(1)
  })

  it.each(['resolve', 'reject'])('keeps later navigation and workspace updates when create finishes with %s', async mode => {
    const previous = note({ id: 'previous' })
    const selected = note({ id: 'selected' })
    const created = { ...note({ id: 'created' }), content: '' }
    let data = workspaceData({ files: [], folders: [], notes: [previous, selected] })
    const queryClient = createQueryClient()
    seedWorkspaceCache(queryClient, data)
    let complete!: () => void
    apiMocks.createNote.mockImplementationOnce(() => new Promise((resolve, reject) => {
      complete = () => mode === 'resolve' ? resolve(created) : reject(new Error('Failed'))
    }))
    const onSelectNotePath = vi.fn()
    const onCreatedNoteReady = vi.fn()
    const { result, rerender } = renderHook(
      (activeNoteId: string) => useWorkspaceActions({
        activeNoteId, data, expandedFolders: {}, onSelectNotePath, onCreatedNoteReady,
        routeNote: null, setExpandedFolders: vi.fn(),
        setData: action => {
          const next = typeof action === 'function' ? action(data) : action
          if (next) seedWorkspaceCache(queryClient, data = next)
        },
      }),
      { wrapper: queryClientWrapper(queryClient), initialProps: previous.id },
    )
    let pending!: Promise<void>
    await act(async () => { pending = result.current.addNote(null) })
    const temporary = onSelectNotePath.mock.calls[0][0]
    rerender(temporary)
    const remote = note({ id: 'from-another-user' })
    data = { ...data, notes: [...data.notes, remote] }
    seedWorkspaceCache(queryClient, data)
    rerender(selected.id)
    await act(async () => { complete(); await pending })
    expect(data.notes.map(n => n.id)).toEqual(mode === 'resolve'
      ? [previous.id, selected.id, remote.id, created.id] : [previous.id, selected.id, remote.id])
    expect(onSelectNotePath).toHaveBeenCalledOnce()
    expect(onCreatedNoteReady).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(queryKeys.note(previous.workspaceId, temporary))).toBeUndefined()
  })

  it('keeps a concurrent move when a favorite update fails', async () => {
    const { result, item, queryClient } = actionsForNote()
    let fail!: () => void
    apiMocks.updateNoteFavorite.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = () => reject(new Error('Busy'))
    }))
    const key = queryKeys.workspaceEntries(item.workspaceId)
    let pending!: Promise<void>
    await act(async () => { pending = result.current.toggleNoteFavorite(item) })
    queryClient.setQueryData(key, { folders: [], files: [], notes: [{ ...item, parentFolderId: 'new', favorite: true }] })
    await act(async () => { fail(); await pending })
    expect(queryClient.getQueryData(key)).toMatchObject({ notes: [{ parentFolderId: 'new', favorite: false }] })
  })

  it('restores only removed entries and leaves a later note selection intact on delete failure', async () => {
    const selected = note({ id: 'original' })
    const fallback = note({ id: 'fallback' })
    const newest = note({ id: 'newest' })
    const folderRow = folder({ id: 'parent' })
    let data = workspaceData({ files: [], folders: [folderRow], notes: [selected, fallback] })
    const queryClient = createQueryClient()
    seedWorkspaceCache(queryClient, data)
    const onSelectNotePath = vi.fn()
    let fail!: () => void
    apiMocks.deleteNote.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = () => reject(new Error('Delete failed'))
    }))
    const { result, rerender } = renderHook(
      (activeNoteId: string) => useWorkspaceActions({
        data, activeNoteId, routeNote: null, expandedFolders: {}, onSelectNotePath,
        setExpandedFolders: vi.fn(),
        setData: action => {
          const next = typeof action === 'function' ? action(data) : action
          if (next) seedWorkspaceCache(queryClient, data = next)
        },
      }),
      { wrapper: queryClientWrapper(queryClient), initialProps: selected.id },
    )
    let pending!: Promise<void>
    await act(async () => { pending = result.current.removeNote(selected) })
    expect(data.notes).toEqual([fallback])
    data = { ...data, notes: [{ ...fallback, favorite: true }, newest] }
    seedWorkspaceCache(queryClient, data)
    rerender(newest.id)
    await act(async () => { fail(); await pending })
    expect(queryClient.getQueryData(queryKeys.workspaceEntries(selected.workspaceId))).toMatchObject({
      notes: [selected, { ...fallback, favorite: true }, newest],
    })
    expect(onSelectNotePath).toHaveBeenCalledOnce()
  })

  it('does not reopen a completed duplicate after switching workspace', async () => {
    const item = note({ id: 'source' })
    const duplicate = { ...note({ id: 'copy' }), content: 'duplicate' }
    let data = workspaceData({ files: [], folders: [], notes: [item] })
    const queryClient = createQueryClient()
    seedWorkspaceCache(queryClient, data)
    const onSelectNotePath = vi.fn()
    let finish!: () => void
    apiMocks.duplicateNote.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(duplicate)
    }))
    const { result, rerender } = renderHook(
      (activeNoteId: string) => useWorkspaceActions({
        data, activeNoteId, routeNote: null, expandedFolders: {}, onSelectNotePath,
        setExpandedFolders: vi.fn(), setData: action => {
          const next = typeof action === 'function' ? action(data) : action
          if (next) data = next
        },
      }),
      { wrapper: queryClientWrapper(queryClient), initialProps: item.id },
    )
    let pending!: Promise<void>
    await act(async () => { pending = result.current.copyNote(item) })
    data = { ...data, workspace: { ...data.workspace, id: 'other' }, notes: [] }
    rerender('elsewhere')
    await act(async () => { finish(); await pending })
    expect(data.notes).toEqual([])
    expect(onSelectNotePath).not.toHaveBeenCalled()
  })

  it('keeps the newer favorite when an older successful response arrives late', async () => {
    const { result, item, queryClient, key } = actionsForNote()
    let finish!: () => void
    apiMocks.updateNoteFavorite.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ...item, favorite: true })
    })).mockResolvedValueOnce({ ...item, favorite: false })
    let first!: Promise<void>
    await act(async () => { first = result.current.toggleNoteFavorite(item) })
    await act(() => result.current.toggleNoteFavorite({ ...item, favorite: true }))
    await act(async () => { finish(); await first })
    expect(queryClient.getQueryData(key)).toMatchObject({ favorite: false })
    expect(queryClient.getQueryData(queryKeys.workspaceEntries(item.workspaceId))).toMatchObject({ notes: [{ favorite: false }] })
  })

  it('finishes a pending creation in its original workspace after switching', async () => {
    const item = note({ id: 'source' })
    const created = { ...note({ id: 'created' }), content: '' }
    const queryClient = createQueryClient()
    const original = workspaceData({ files: [], folders: [], notes: [item] })
    const other = workspaceData({ files: [], folders: [], notes: [] })
    other.workspace.id = 'other'
    seedWorkspaceCache(queryClient, original)
    seedWorkspaceCache(queryClient, other)
    const onSelectNotePath = vi.fn()
    let finish!: () => void
    apiMocks.createNote.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(created)
    }))
    const { result, rerender } = renderHook(
      (data: WorkspaceData) => useWorkspaceActions({
        data, activeNoteId: data.notes[0]?.id ?? null, routeNote: null, expandedFolders: {}, onSelectNotePath,
        setExpandedFolders: vi.fn(), setData: action => {
          const current = { ...data, ...queryClient.getQueryData<Partial<WorkspaceData>>(queryKeys.workspaceEntries(data.workspace.id)) }
          const next = typeof action === 'function' ? action(current) : action
          if (next) seedWorkspaceCache(queryClient, next)
        },
      }),
      { wrapper: queryClientWrapper(queryClient), initialProps: original },
    )
    let pending!: Promise<void>
    await act(async () => { pending = result.current.addNote(null) })
    rerender(other)
    await act(async () => { finish(); await pending })
    expect(onSelectNotePath).toHaveBeenCalledOnce()
    expect(queryClient.getQueryData(queryKeys.workspaceEntries('other'))).toMatchObject({ notes: [] })
    expect(queryClient.getQueryData(queryKeys.workspaceEntries(original.workspace.id))).toMatchObject({
      notes: [item, { id: created.id }],
    })
  })

  it("seeds the created note content into the note query cache", async () => {
    const createdNote = {
      ...note({ id: "note_created", name: "Untitled" }),
      content: "",
    } satisfies Note;
    let data: WorkspaceData | null = workspaceData({
      files: [],
      folders: [],
      notes: [],
    });
    const queryClient = createQueryClient();
    seedWorkspaceCache(queryClient, data);
    let pending: NoteMetadata | undefined
    apiMocks.createNote.mockImplementationOnce(async () => {
      pending = data?.notes[0]
      return createdNote
    });
    const onSelectNotePath = vi.fn();

    const { result } = renderHook(
      () => useWorkspaceActions({
        activeNoteId: null,
        data,
        expandedFolders: {},
        onSelectNotePath,
        routeNote: null,
        setData: (updater: SetStateAction<WorkspaceData | null>) => {
          data = typeof updater === "function" ? updater(data) : updater;
          if (data) {
            seedWorkspaceCache(queryClient, data);
          }
        },
        setExpandedFolders: vi.fn(),
      }),
      { wrapper: queryClientWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.addNote(null);
    });

    expect(pending?.permissions).toMatchObject({ canMove: false, canDelete: false, canShare: false, canFavorite: false })
    expect(apiMocks.createNote).toHaveBeenCalledWith("workspace_1", null);
    expect(queryClient.getQueryData(queryKeys.note("workspace_1", createdNote.id))).toEqual(createdNote);
    expect(data?.notes).toEqual([note({
      id: createdNote.id,
      name: createdNote.name,
    })]);
    expect(onSelectNotePath).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/^optimistic-note-/),
    );
    const optimisticNoteId = onSelectNotePath.mock.calls[0]?.[0] as string;
    expect(isOptimisticNoteId(optimisticNoteId)).toBe(true);
    expect(queryClient.getQueryData(queryKeys.note("workspace_1", optimisticNoteId))).toBeUndefined();
    expect(onSelectNotePath).toHaveBeenNthCalledWith(2, createdNote.id, { replace: true });
  });

  it("optimistically removes a trashed folder tree and navigates away from removed active notes", async () => {
    const parent = folder({ id: "folder_parent", name: "Parent" });
    const child = folder({ id: "folder_child", name: "Child", parentFolderId: parent.id });
    const activeNote = note({ id: "note_active", name: "Active", parentFolderId: child.id });
    const siblingNote = note({ id: "note_sibling", name: "Sibling" });
    const childFile = file({ id: "file_child", name: "child.png", parentFolderId: child.id });
    const rootFile = file({ id: "file_root", name: "root.png" });
    let data: WorkspaceData | null = workspaceData({
      files: [childFile, rootFile],
      folders: [parent, child],
      notes: [activeNote, siblingNote],
    });
    let expandedFolders: Record<string, boolean> = {
      [parent.id]: true,
      [child.id]: true,
    };
    const queryClient = createQueryClient();
    seedWorkspaceCache(queryClient, data);
    queryClient.setQueryData(queryKeys.note("workspace_1", activeNote.id), {
      ...activeNote,
      content: "active",
    } satisfies Note);
    apiMocks.deleteFolder.mockResolvedValueOnce(undefined);
    const onSelectNotePath = vi.fn();
    queryClient.setQueryData(queryKeys.collabSession(activeNote.id), { initialState: "stale" });

    const { result } = renderHook(
      () => useWorkspaceActions({
        activeNoteId: activeNote.id,
        data,
        expandedFolders,
        onSelectNotePath,
        routeNote: null,
        setData: (updater: SetStateAction<WorkspaceData | null>) => {
          data = typeof updater === "function" ? updater(data) : updater;
          if (data) {
            seedWorkspaceCache(queryClient, data);
          }
        },
        setExpandedFolders: (updater: SetStateAction<Record<string, boolean>>) => {
          expandedFolders = typeof updater === "function" ? updater(expandedFolders) : updater;
        },
      }),
      { wrapper: queryClientWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.removeFolder(parent);
    });

    expect(apiMocks.deleteFolder).toHaveBeenCalledWith("workspace_1", parent.id);
    expect(data?.folders.map((candidate) => candidate.id)).toEqual([]);
    expect(data?.files.map((candidate) => candidate.id)).toEqual([rootFile.id]);
    expect(data?.notes.map((candidate) => candidate.id)).toEqual([siblingNote.id]);
    expect(expandedFolders).toEqual({});
    expect(queryClient.getQueryData(queryKeys.collabSession(activeNote.id))).toBeUndefined();
    expect(onSelectNotePath).toHaveBeenCalledWith(siblingNote.id, { replace: true });
    expect(queryClient.getQueryData(queryKeys.note("workspace_1", activeNote.id))).toBeUndefined();
    expect(toastMocks.success).toHaveBeenCalledWith("Moved \"Parent\" to trash.", expect.any(Object));
  });

  it("rolls back folder delete state and active-note navigation when trashing fails", async () => {
    const parent = folder({ id: "folder_parent", name: "Parent" });
    const child = folder({ id: "folder_child", name: "Child", parentFolderId: parent.id });
    const activeNote = note({ id: "note_active", name: "Active", parentFolderId: child.id });
    const siblingNote = note({ id: "note_sibling", name: "Sibling" });
    const childFile = file({ id: "file_child", name: "child.png", parentFolderId: child.id });
    const rootFile = file({ id: "file_root", name: "root.png" });
    let data: WorkspaceData | null = workspaceData({
      files: [childFile, rootFile],
      folders: [parent, child],
      notes: [activeNote, siblingNote],
    });
    const queryClient = createQueryClient();
    let expandedFolders: Record<string, boolean> = {
      [parent.id]: true,
      [child.id]: true,
    };
    seedWorkspaceCache(queryClient, data);
    const activeFullNote = { ...activeNote, content: "active" } satisfies Note;
    queryClient.setQueryData(queryKeys.note("workspace_1", activeNote.id), activeFullNote);
    apiMocks.deleteFolder.mockRejectedValueOnce(new Error("Delete failed"));
    const onSelectNotePath = vi.fn();

    const { result } = renderHook(
      () => useWorkspaceActions({
        activeNoteId: activeNote.id,
        data,
        expandedFolders,
        onSelectNotePath,
        routeNote: null,
        setData: (updater: SetStateAction<WorkspaceData | null>) => {
          data = typeof updater === "function" ? updater(data) : updater;
          if (data) {
            seedWorkspaceCache(queryClient, data);
          }
        },
        setExpandedFolders: (updater: SetStateAction<Record<string, boolean>>) => {
          expandedFolders = typeof updater === "function" ? updater(expandedFolders) : updater;
        },
      }),
      { wrapper: queryClientWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.removeFolder(parent);
    });

    expect(queryClient.getQueryData(queryKeys.workspaceEntries("workspace_1"))).toEqual({
      files: [childFile, rootFile],
      folders: [parent, child],
      notes: [activeNote, siblingNote],
    });
    expect(queryClient.getQueryData(queryKeys.note("workspace_1", activeNote.id))).toEqual(activeFullNote);
    expect(expandedFolders).toEqual({
      [parent.id]: true,
      [child.id]: true,
    });
    expect(onSelectNotePath).toHaveBeenNthCalledWith(1, siblingNote.id, { replace: true });
    expect(onSelectNotePath).toHaveBeenNthCalledWith(2, activeNote.id, { replace: true });
    expect(toastMocks.error).toHaveBeenCalledWith("Delete failed");
  });

  it("rolls back active-note navigation when note trashing fails", async () => {
    const activeNote = note({ id: "note_active", name: "Active" });
    const siblingNote = note({ id: "note_sibling", name: "Sibling" });
    let data: WorkspaceData | null = workspaceData({
      files: [],
      folders: [],
      notes: [activeNote, siblingNote],
    });
    const queryClient = createQueryClient();
    seedWorkspaceCache(queryClient, data);
    const activeFullNote = { ...activeNote, content: "active" } satisfies Note;
    queryClient.setQueryData(queryKeys.note("workspace_1", activeNote.id), activeFullNote);
    apiMocks.deleteNote.mockRejectedValueOnce(new Error("Delete failed"));
    const onSelectNotePath = vi.fn();

    const { result } = renderHook(
      () => useWorkspaceActions({
        activeNoteId: activeNote.id,
        data,
        expandedFolders: {},
        onSelectNotePath,
        routeNote: null,
        setData: (updater: SetStateAction<WorkspaceData | null>) => {
          data = typeof updater === "function" ? updater(data) : updater;
          if (data) {
            seedWorkspaceCache(queryClient, data);
          }
        },
        setExpandedFolders: vi.fn(),
      }),
      { wrapper: queryClientWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.removeNote(activeNote);
    });

    expect(queryClient.getQueryData(queryKeys.workspaceEntries("workspace_1"))).toEqual({
      files: [],
      folders: [],
      notes: [activeNote, siblingNote],
    });
    expect(queryClient.getQueryData(queryKeys.note("workspace_1", activeNote.id))).toEqual(activeFullNote);
    expect(onSelectNotePath).toHaveBeenNthCalledWith(1, siblingNote.id, { replace: true });
    expect(onSelectNotePath).toHaveBeenNthCalledWith(2, activeNote.id, { replace: true });
    expect(toastMocks.error).toHaveBeenCalledWith("Delete failed");
  });
});

function queryClientWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
}

function seedWorkspaceCache(queryClient: QueryClient, data: WorkspaceData) {
  queryClient.setQueryData(queryKeys.workspaceView(data.workspace.id), {
    permissions: data.permissions,
    workspace: data.workspace,
  });
  queryClient.setQueryData(queryKeys.workspaceEntries(data.workspace.id), {
    files: data.files,
    folders: data.folders,
    notes: data.notes,
  });
}

function workspaceData({
  files,
  folders,
  notes,
}: {
  files: Array<FileAsset>;
  folders: Array<Folder>;
  notes: Array<NoteMetadata>;
}): WorkspaceData {
  const now = "2026-06-16T00:00:00.000Z";
  return {
    files,
    folders,
    notes,
    permissions: {
      canCreateRootEntries: true,
      canManageWorkspace: true,
      canUseTrash: true,
      membershipRole: "owner",
    },
    workspace: {
      config: {},
      createdAt: now,
      createdByUserId: "user_1",
      default: true,
      handle: "hunvreus",
      id: "workspace_1",
      image: null,
      name: "Classy",
      updatedAt: now,
    },
  };
}

function folder(input: Partial<Folder> & Pick<Folder, "id">): Folder {
  return {
    createdAt: "2026-06-16T00:00:00.000Z",
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    name: input.id,
    parentFolderId: null,
    permissions,
    updatedAt: "2026-06-16T00:00:00.000Z",
    workspaceId: "workspace_1",
    ...input,
  };
}

function note(input: Partial<NoteMetadata> & Pick<NoteMetadata, "id">): NoteMetadata {
  const { id, ...overrides } = input;
  return {
    createdAt: "2026-06-16T00:00:00.000Z",
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    locked: false,
    name: input.id,
    parentFolderId: null,
    permissions,
    updatedAt: "2026-06-16T00:00:00.000Z",
    workspaceId: "workspace_1",
    ...overrides,
    id,
  };
}

function file(input: Partial<FileAsset> & Pick<FileAsset, "id">): FileAsset {
  const { id, ...overrides } = input;
  return {
    createdAt: "2026-06-16T00:00:00.000Z",
    createdByAgentId: null,
    createdByUserId: "user_1",
    deletedAt: null,
    favorite: false,
    kind: "image",
    mimeType: "image/png",
    name: input.id,
    parentFolderId: null,
    path: input.id,
    permissions,
    size: 128,
    state: "ready",
    updatedAt: "2026-06-16T00:00:00.000Z",
    workspaceId: "workspace_1",
    ...overrides,
    id,
  };
}
