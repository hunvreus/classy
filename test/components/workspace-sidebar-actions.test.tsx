// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { SidebarProvider } from '@/components/ui/sidebar'
import { workspaceHeader } from '@/features/workspace/page/header'
import { DocumentHeader } from '@/features/workspace/page/document-header'
import { noteCommands } from '@/features/workspace/search-commands'
import { WorkspaceSidebar } from '@/features/workspace/sidebar'
import { defaultEditorPreferences, defaultWorkspaceSidebarPreferences } from '@/lib/user/config'
import type {
  FileAsset,
  EntryTarget,
  Folder,
  NoteMetadata,
  ResourcePermissions,
  WorkspaceData,
  WorkspaceUser,
} from '@/lib/workspace/types'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href="/route" {...props}>{children}</a>
  ),
}))

vi.mock('@/features/workspace/share/use-resource-shares', () => ({
  useResourceShares: () => ({ data: undefined }),
}))

vi.mock('@/features/workspace/sidebar/notifications', () => ({
  useSidebarNotifications: () => ({ unread: false, render: () => null }),
}))

vi.mock('@/features/workspace/sidebar/user-menu', () => ({
  SidebarUserMenu: () => <button type="button">User menu</button>,
}))

vi.mock('@/features/workspace/sidebar/workspace-picker', () => ({
  WorkspacePicker: () => <button type="button">Workspace picker</button>,
}))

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

const currentUser: WorkspaceUser = {
  email: 'user@example.com',
  handle: 'user',
  id: 'user_1',
  image: null,
  name: 'User',
}

describe('Workspace resource actions', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
    globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches: false,
      media: query,
      onchange: null,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    }))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['expanded', 'closed', 'delayed'])('reveals the selected note with a large folder %s', state => {
    const data = workspaceData()
    const [first] = data.notes
    data.notes = Array.from({ length: 110 }, (_, i) => ({ ...first, id: 'note-' + i, name: 'Note ' + i }))
    if (state === 'closed') data.notes[109].parentFolderId = null
    vi.useFakeTimers()
    const finishFrames = () => {
      for (let i = 0; i < 5; i++) act(() => { vi.advanceTimersToNextFrame() })
    }
    const scroll = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scroll
    try {
      const sidebar = renderSidebar({
        data, activeNoteId: 'note-109', expandedFolders: { folder_1: state === 'expanded' },
      })
      const rows = () => document.querySelectorAll('[data-sidebar-note-id]')
      if (state === 'delayed') {
        finishFrames()
        expect(scroll).not.toHaveBeenCalled()
        sidebar.rerender({ expandedFolders: { folder_1: true } })
      }
      if (state !== 'closed') {
        expect(rows().length).toBeGreaterThan(0)
        expect(rows().length).toBeLessThan(data.notes.length)
        expect(scroll).not.toHaveBeenCalled()
        finishFrames()
      }
      const selected = document.querySelector('[data-sidebar-note-id="note-109"]')
      expect(selected).not.toBeNull()
      expect(scroll).toHaveBeenCalledOnce()
      expect(scroll.mock.contexts[0] === selected).toBe(true)
      expect(rows()).toHaveLength(state === 'closed' ? 1 : data.notes.length)
      sidebar.rerender({ expandedFolders: { folder_1: state !== 'closed', another: true } })
      expect(scroll).toHaveBeenCalledOnce()
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it.each([true, false])('keeps the separated panel toggle last with Save visible = %s', save => {
    const toggle = vi.fn()
    render(
      <TooltipProvider>
        <SidebarProvider>
          <DocumentHeader
            withBorder={false}
            actions={{ label: 'Actions', items: null }}
            details={{ open: false, toggle }}
            save={save ? { disabled: false, onClick: vi.fn() } : undefined}
          />
        </SidebarProvider>
      </TooltipProvider>,
    )
    const button = screen.getByRole('button', { name: 'Open details' })
    const separator = button.previousElementSibling
    expect(button.nextElementSibling).toBeNull()
    expect(separator?.getAttribute('role')).toBe('separator')
    const actions = screen.getByRole('button', { name: 'Actions' })
    if (save) {
      const saveButton = screen.getByRole('button', { name: 'Save' })
      expect(separator?.previousElementSibling).toBe(saveButton)
      expect(saveButton.previousElementSibling).toBe(actions)
    } else expect(separator?.previousElementSibling).toBe(actions)
    fireEvent.click(button)
    expect(toggle).toHaveBeenCalledOnce()
  })

  it('counts from the file timestamp even while the document is idle', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-02T09:00:59Z'))
    const showUpdated = vi.fn()
    const updatedAt = '2026-01-02T09:00:00Z'
    render(
      <TooltipProvider>
        <SidebarProvider>
          <DocumentHeader
            withBorder={false}
            updatedAt={updatedAt}
            details={{ open: false, toggle: vi.fn(), showUpdated }}
          />
        </SidebarProvider>
      </TooltipProvider>,
    )
    expect(screen.getByText('Updated just now').getAttribute('datetime')).toBe(updatedAt)
    act(() => { vi.advanceTimersByTime(1000) })
    fireEvent.click(screen.getByRole('button', { name: 'Updated 1 min ago' }))
    expect(showUpdated).toHaveBeenCalledOnce()
  })

  it('keeps the Trash preview header visible and inactive until restored', () => {
    const note = { ...workspaceData().notes[0], content: 'Roadmap' }
    const action = vi.fn()
    const header = (deletedAt: string | null) => (
      <TooltipProvider>
        <SidebarProvider>
          <DocumentHeader
            {...workspaceHeader({
              note: { ...note, deletedAt }, workspaceHandle: 'team', statsLabel: '1 word · 7 characters',
              mode: { previews: defaultEditorPreferences.previews, select: action },
              collabIssue: 'none', commentCount: 0, presenceUsers: [], locked: false,
              onShare: action, onCopyUrl: action, onCopyMarkdown: action, onDownload: action,
              onDelete: action, onDuplicate: action, onMove: action, onLock: action, onToggleFavorite: action,
            })}
            withBorder
            details={deletedAt ? undefined : { open: false, toggle: action, showUpdated: action, showComments: action }}
          />
        </SidebarProvider>
      </TooltipProvider>
    )
    const { rerender } = render(header(note.updatedAt))
    const controls = () => ['Share', /^Updated/, 'Comments', 'Note actions'].map(name =>
      screen.getByRole<HTMLButtonElement>('button', { name }))
    expect(controls().every(button => button.disabled)).toBe(true)
    expect(screen.getByText('1 word · 7 characters').classList.contains('opacity-50')).toBe(true)
    expect(screen.getByText('Back to Trash').closest('a')).toBeTruthy()
    rerender(header(null))
    expect(controls().every(button => !button.disabled)).toBe(true)
    expect(screen.getByText('1 word · 7 characters').classList.contains('opacity-50')).toBe(false)
  })

  it('shows a footer border only while more sidebar content is below the viewport', () => {
    let resize: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(readonly update: () => void) {}
      observe(element: HTMLElement) {
        if (element.dataset.sidebar === 'content') resize = this.update
      }
      disconnect() {}
    })
    renderSidebar()
    const content = document.querySelector<HTMLElement>('[data-sidebar=content]')!
    const header = document.querySelector('[data-sidebar=header]')!
    const footer = document.querySelector('[data-sidebar=footer]')!
    const borders = () => [header, footer].map(el => el.classList.contains('border-sidebar-border'))
    Object.defineProperty(content, 'clientHeight', { value: 500 })
    Object.defineProperty(content, 'scrollHeight', { value: 800, configurable: true })
    act(() => resize())
    expect(borders()).toEqual([false, true])
    content.scrollTop = 299
    fireEvent.scroll(content)
    expect(borders()).toEqual([true, true])
    content.scrollTop = 300
    fireEvent.scroll(content)
    expect(borders()).toEqual([true, false])
    content.scrollTop = 0
    Object.defineProperty(content, 'scrollHeight', { value: 500 })
    act(() => resize())
    expect(borders()).toEqual([false, false])
  })

  it('keeps Search and workspace actions in the header and the user menu in the footer', () => {
    const handlers = renderSidebar()
    const menu = screen.getByText('Search').closest('[data-slot=sidebar-menu]')
    expect(Array.from(menu!.children, row => row.textContent)).toEqual([
      expect.stringContaining('Search'), 'New note', 'New folder',
    ])
    expect(screen.getByRole('button', { name: 'User menu' }).closest('[data-sidebar=footer]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New note' }))
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    expect(handlers.onCreateNote).toHaveBeenCalledWith(null)
    expect(handlers.onCreateFolder).toHaveBeenCalledWith(null, 'workspace')
  })

  it('disables both root actions when creation is restricted', () => {
    const data = workspaceData()
    data.permissions.canCreateRootEntries = false
    renderSidebar({ data })
    for (const name of ['New note', 'New folder']) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true)
    }
  })

  it('omits the workspace Trash link without permission', () => {
    const data = workspaceData()
    data.permissions.canUseTrash = false
    renderSidebar({ data })
    expect(screen.queryByText('Trash')).toBeNull()
  })

  it('places Show more and Show less directly after the last visible favorite', () => {
    const data = workspaceData()
    data.notes = Array.from({ length: 6 }, (_, index) => ({
      ...data.notes[0], id: 'favorite_' + index, name: 'Favorite ' + index, favorite: true,
    }))
    renderSidebar({ data })
    const list = screen.getByText('Favorites').closest('[data-slot=sidebar-menu]')!
    const toggle = screen.getByRole('button', { name: 'Show more' })
    expect(list.lastElementChild).toBe(toggle.parentElement)
    expect(list.children).toHaveLength(7)
    expect(list.lastElementChild?.previousElementSibling?.textContent).toContain('Favorite 4')
    fireEvent.click(toggle)
    expect(list.lastElementChild).toBe(screen.getByRole('button', { name: 'Show less' }).parentElement)
    expect(list.children).toHaveLength(8)
    expect(list.lastElementChild?.previousElementSibling?.textContent).toContain('Favorite 5')
  })

  it('renders explicit action menus for folders, notes, and files', () => {
    renderSidebar()

    expect(screen.getByRole('button', { name: 'Folder actions for Projects' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Note actions for Roadmap' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'File actions for budget.csv' })).toBeTruthy()
  })

  it.each(['Enter', ' ', 'ArrowDown'])('opens an unused action menu with %s and restores focus on Escape', async key => {
    const handlers = renderSidebar()
    const trigger = () => screen.getByRole('button', { name: 'Note actions for Roadmap' })
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    act(() => trigger().focus())
    expect(document.activeElement).toBe(trigger())
    fireEvent.keyDown(trigger(), { key })
    const menu = await screen.findByRole('menu')
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'))
    fireEvent.keyDown(menu, { key: 'Escape' })
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()))
    expect(handlers.onSelectNote).not.toHaveBeenCalled()
  })

  it('selects the file in the current workspace without opening a window', () => {
    const handlers = renderSidebar()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    fireEvent.click(screen.getByRole('button', { name: 'budget.csv' }))
    expect(handlers.onSelectFile).toHaveBeenCalledWith('file_1')
    expect(open).not.toHaveBeenCalled()
  })

  it('does not trigger row actions when an action menu is clicked', () => {
    const handlers = renderSidebar()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)

    fireEvent.click(screen.getByRole('button', { name: 'Folder actions for Projects' }))
    fireEvent.click(screen.getByRole('button', { name: 'Note actions for Roadmap' }))
    fireEvent.click(screen.getByRole('button', { name: 'File actions for budget.csv' }))

    expect(handlers.onToggleFolder).not.toHaveBeenCalled()
    expect(handlers.onSelectNote).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('prefetches notes on hover and keyboard focus', () => {
    const handlers = renderSidebar()
    const note = screen.getByRole('button', { name: 'Roadmap' })

    fireEvent.pointerEnter(note)
    fireEvent.focus(note)

    expect(handlers.onPrefetchNote).toHaveBeenCalledWith('note_1')
    expect(handlers.onPrefetchNote).toHaveBeenCalledTimes(2)
    expect(handlers.onSelectNote).not.toHaveBeenCalled()
  })

  it('uses current callbacks, drag permissions and export access when reusing a row', async () => {
    const data = workspaceData()
    const { rerender, onSelectNote, noteActions, onImportFiles } = renderSidebar({ data })
    const select = vi.fn()
    const duplicate = vi.fn()
    const row = screen.getByRole('button', { name: 'Roadmap' })
    rerender({ onSelectNote: select })
    fireEvent.click(row)
    expect(select).toHaveBeenCalledWith('note_1')
    expect(onSelectNote).not.toHaveBeenCalled()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note actions for Roadmap' }), { button: 0 })
    const item = await screen.findByRole('menuitem', { name: 'Duplicate' })
    rerender({ noteActions: { ...noteActions, onDuplicate: duplicate } })
    fireEvent.click(item)
    expect(duplicate).toHaveBeenCalledWith(data.notes[0])
    expect(noteActions.onDuplicate).not.toHaveBeenCalled()

    rerender({
      data: { ...data, permissions: { ...data.permissions, membershipRole: null } },
      noteActions: { ...noteActions, onDownload: undefined },
    })
    fireEvent.drop(row, { dataTransfer: { files: [new File([], 'upload.txt')], types: ['Files'] } })
    expect(onImportFiles).not.toHaveBeenCalled()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note actions for Roadmap' }), { button: 0 })
    expect(await screen.findByRole('menuitem', { name: 'Duplicate' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Export...' })).toBeNull()
  })

  it('keeps selection, focus and updated order across nested notes and favorites', () => {
    const data = workspaceData()
    const roadmap = { ...data.notes[0], favorite: true }
    const plans = { ...roadmap, id: 'plans', name: 'Plans', updatedAt: '2026-07-01' }
    data.notes = [roadmap, plans]
    const { rerender } = renderSidebar({ data })
    const preferences = {
      ...defaultEditorPreferences,
      sidebar: { workspaces: { workspace_1: {
        ...defaultWorkspaceSidebarPreferences,
        sections: { favorites: { sort: 'updated' as const }, workspace: { sort: 'updated' as const } },
      } } },
    }
    const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-note-id]'))
    for (const row of rows()) row.scrollIntoView = vi.fn()
    rerender({ preferences, activeNoteId: roadmap.id })
    expect(rows().map(row => row.title)).toEqual(['Plans', 'Roadmap', 'Plans', 'Roadmap'])
    const button = rows()[3]
    act(() => button.focus())
    rerender({ preferences, activeNoteId: plans.id, data: {
      ...data, notes: [{ ...roadmap, updatedAt: '2026-08-01' }, plans],
    } })
    expect(rows().map(row => row.title)).toEqual(['Roadmap', 'Plans', 'Roadmap', 'Plans'])
    expect(rows().map(row => row.dataset.active)).toEqual(['false', 'true', 'false', 'true'])
    expect(document.activeElement).toBe(button)
  })

  it('invokes actions from the explicit action menus', async () => {
    const handlers = renderSidebar()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Folder actions for Projects' }), {
      button: 0,
      ctrlKey: false,
    })
    const newNote = await screen.findByRole('menuitem', { name: 'New note' })
    expect(newNote.classList.contains('text-sm')).toBe(true)
    expect(newNote.classList.contains('font-medium')).toBe(false)
    fireEvent.click(newNote)
    expect(handlers.onCreateNote).toHaveBeenCalledWith('folder_1')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note actions for Roadmap' }), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    expect(handlers.noteActions.onDuplicate).toHaveBeenCalledWith(expect.objectContaining({ id: 'note_1' }))

    fireEvent.pointerDown(screen.getByRole('button', { name: 'File actions for budget.csv' }), {
      button: 0,
      ctrlKey: false,
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move...' }))
    expect(handlers.onMoveFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'file_1' }))
  }, 10_000)

  it.each(['Folder actions for Projects', 'Note actions for Roadmap'])('omits member-only exports for guests in %s', async label => {
    const data = workspaceData()
    data.permissions = { ...data.permissions, membershipRole: null, canManageWorkspace: false }
    const { noteActions } = renderSidebar({ data })
    fireEvent.pointerDown(screen.getByRole('button', { name: label }), { button: 0 })
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Export...' })).toBeNull()
    expect(noteCommands(data.notes[0], noteActions).map(command => command.label)).not.toContain('Export note')
  })

  it('limits search commands by note permission and dispatches them to the same handlers as the menus', () => {
    const { noteActions } = renderSidebar()
    const note = workspaceData().notes[0]
    note.permissions = { ...note.permissions, canMove: false, canLock: false, canDelete: false }
    const commands = noteCommands(note, noteActions)
    expect(commands.map(command => command.label)).toEqual(['Favorite', 'Share', 'Export note', 'Copy note URL', 'Duplicate note'])
    commands.find(command => command.label === 'Duplicate note')?.run()
    expect(noteActions.onDuplicate).toHaveBeenCalledWith(note)
  })

  it('hides archive import actions from regular workspace members', async () => {
    const data = workspaceData()
    data.permissions = {
      ...data.permissions,
      canManageWorkspace: false,
      membershipRole: 'member',
    }
    renderSidebar({ data })

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Folder actions for Projects' }), {
      button: 0,
      ctrlKey: false,
    })

    expect(await screen.findByRole('menuitem', { name: 'New note' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Import...' })).toBeNull()
  })

  it('drops onto files by moving to the file parent folder', () => {
    const data = workspaceData()
    data.folders.push({
      ...data.folders[0],
      id: 'folder_2',
      name: 'Archive',
    })
    data.files[0] = {
      ...data.files[0],
      parentFolderId: 'folder_2',
      path: 'Archive / budget.csv',
    }
    const dragItem = { type: 'note' as const, id: 'note_1' }
    const handlers = renderSidebar({
      data,
      dragItem,
      expandedFolders: { folder_1: true, folder_2: true },
    })

    fireEvent.drop(screen.getByRole('button', { name: 'budget.csv' }))

    expect(handlers.onDropFolder).toHaveBeenCalledWith(dragItem, 'folder_2')
  })

  it('does not let same-folder file drops bubble to root', () => {
    const dragItem = { type: 'note' as const, id: 'note_1' }
    const handlers = renderSidebar({ dragItem })

    fireEvent.drop(screen.getByRole('button', { name: 'budget.csv' }))

    expect(handlers.onDropFolder).not.toHaveBeenCalled()
  })

  it.each(['Roadmap', 'budget.csv'])('imports desktop files into the parent of %s', target => {
    const handlers = renderSidebar()
    const files = [new File(['text'], 'note.md')]
    const dataTransfer = { files, types: ['Files'], dropEffect: 'none' }
    const row = screen.getByRole('button', { name: target })
    fireEvent.dragOver(row, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(row, { dataTransfer })
    expect(handlers.onImportFiles).toHaveBeenCalledExactlyOnceWith(files, 'folder_1')
    expect(handlers.onDropFolder).not.toHaveBeenCalled()
  })

  it.each(['Roadmap', 'budget.csv'])('rejects drops on %s in a read-only folder even when root is writable', target => {
    const data = workspaceData()
    data.folders[0].permissions = { ...permissions, canCreateChildren: false }
    const handlers = renderSidebar({ data, dragTarget: 'destination:workspace:root' })
    const dataTransfer = { files: [new File(['text'], 'note.md')], types: ['Files'], dropEffect: 'copy' }
    const row = screen.getByRole('button', { name: target })
    fireEvent.dragOver(row, { dataTransfer })
    expect(dataTransfer.dropEffect).toBe('none')
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith(null)
    fireEvent.drop(row, { dataTransfer })
    expect(handlers.onImportFiles).not.toHaveBeenCalled()
  })

  it('clears the previous highlight on a rejected move to root', () => {
    const data = workspaceData()
    data.notes[0].parentFolderId = null
    const handlers = renderSidebar({
      data, dragItem: { type: 'note', id: 'note_1' }, dragTarget: 'destination:workspace:folder_1',
    })
    fireEvent.dragOver(screen.getByText('Workspace'), { dataTransfer: { types: [], files: [], dropEffect: 'move' } })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith(null)
    expect(handlers.onDropFolder).not.toHaveBeenCalled()
  })

  it('adds desktop files to the folder targeted in the sidebar', () => {
    const handlers = renderSidebar()
    const files = [new File(['# Notes'], 'notes.md', { type: 'text/markdown' })]

    fireEvent.drop(screen.getByRole('button', { name: 'Projects' }), {
      dataTransfer: { files, types: ['Files'] },
    })

    expect(handlers.onImportFiles).toHaveBeenCalledWith(files, 'folder_1')
    expect(handlers.onDropFolder).not.toHaveBeenCalled()
  })

  it('resolves desktop and internal drags to the same visual destination', () => {
    const data = workspaceData()
    data.folders.push({
      ...data.folders[0],
      id: 'folder_2',
      name: 'Archive',
    })
    data.files[0] = {
      ...data.files[0],
      parentFolderId: 'folder_2',
      path: 'Archive / budget.csv',
    }
    const handlers = renderSidebar({
      data,
      dragItem: { type: 'note', id: 'note_1' },
      expandedFolders: { folder_1: true, folder_2: true },
    })
    const transfer = { dropEffect: 'none', files: [], types: [] }

    fireEvent.dragOver(screen.getByRole('button', { name: 'budget.csv' }), { dataTransfer: transfer })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:folder_2')

    fireEvent.dragOver(screen.getByRole('button', { name: 'Archive' }), {
      dataTransfer: { dropEffect: 'none', files: [new File(['x'], 'x.md')], types: ['Files'] },
    })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:folder_2')
  })

  it('keeps the folder destination across its full row and children', () => {
    const handlers = renderSidebar()
    const transfer = {
      dropEffect: 'none',
      files: [new File(['x'], 'x.md')],
      types: ['Files'],
    }
    const folderArea = document.querySelector('[data-sidebar-folder-drop-id="folder_1"]')
    expect(folderArea).toBeTruthy()

    fireEvent.dragOver(screen.getByRole('button', { name: 'Folder actions for Projects' }), { dataTransfer: transfer })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:folder_1')

    fireEvent.dragOver(screen.getByRole('button', { name: 'Roadmap' }), { dataTransfer: transfer })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:folder_1')

    fireEvent.dragOver(folderArea as Element, { dataTransfer: transfer })
    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:folder_1')
  })

  it('uses the workspace label as the root destination target', () => {
    const data = workspaceData()
    data.notes[0] = { ...data.notes[0], parentFolderId: null }
    const handlers = renderSidebar({ data })

    fireEvent.dragOver(screen.getByRole('button', { name: 'Roadmap' }), {
      dataTransfer: { dropEffect: 'none', files: [new File(['x'], 'x.md')], types: ['Files'] },
    })

    expect(handlers.onSetDragTarget).toHaveBeenLastCalledWith('destination:workspace:root')
  })
})

function renderSidebar(options: {
  activeNoteId?: string
  data?: WorkspaceData
  dragItem?: EntryTarget
  dragTarget?: string | null
  expandedFolders?: Record<string, boolean>
} = {}) {
  const data = options.data ?? workspaceData()
  const rename = () => ({
    session: null, start: vi.fn(), cancel: vi.fn(), setDraft: vi.fn(), submit: vi.fn(async () => true),
  })
  const handlers = {
    noteActions: {
      onCopyMarkdown: vi.fn(), onCopyUrl: vi.fn(), onDelete: vi.fn(),
      onDownload: data.permissions.membershipRole ? vi.fn() : undefined,
      onDuplicate: vi.fn(), onLock: vi.fn(), onMove: vi.fn(), onShare: vi.fn(), onToggleFavorite: vi.fn(),
    },
    onCreateFolder: vi.fn(),
    onCreateNote: vi.fn(),
    onCreateWorkspace: vi.fn(async () => undefined),
    onDeleteFile: vi.fn(),
    onDeleteFolder: vi.fn(),
    onDownloadFolder: data.permissions.membershipRole ? vi.fn() : undefined,
    onDownloadWorkspace: vi.fn(),
    onDragEnd: vi.fn(),
    onDragStart: vi.fn(),
    onImportFiles: vi.fn(),
    onDropFolder: vi.fn(),
    onDropTrash: vi.fn(),
    onMoveFile: vi.fn(),
    onMoveFolder: vi.fn(),
    onOpenSearch: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onPrefetchNote: vi.fn(),
    onSelectFile: vi.fn(),
    onSelectNote: vi.fn(),
    onSetDragTarget: vi.fn(),
    onSetWorkspaceSidebarPreferences: vi.fn(),
    onShareFolder: vi.fn(),
    onSignOut: vi.fn(),
    onToggleFileFavorite: vi.fn(),
    onToggleFolder: vi.fn(),
    onToggleFolderFavorite: vi.fn(),
  }

  const expandedFolders = options.expandedFolders ?? { folder_1: true }
  const sidebar = (changes: Partial<ComponentProps<typeof WorkspaceSidebar>> = {}) => (
    <TooltipProvider>
      <SidebarProvider persist={false}>
        <WorkspaceSidebar
          activeFolderId={null}
          activeNoteKey={null}
          activeNoteId={options.activeNoteId ?? null}
          activeTrash={false}
          activeWorkspaceId="workspace_1"
          currentUser={currentUser}
          data={data}
          dragItem={options.dragItem ?? null}
          dragTarget={options.dragTarget ?? null}
          expandedFolders={expandedFolders}
          fileRename={rename()}
          folderRename={rename()}
          preferences={defaultEditorPreferences}
          {...handlers}
          {...changes}
        />
      </SidebarProvider>
    </TooltipProvider>
  )

  const view = render(sidebar())
  return { ...handlers, rerender: (changes: Partial<ComponentProps<typeof WorkspaceSidebar>>) => view.rerender(sidebar(changes)) }
}

function workspaceData(): WorkspaceData {
  const now = '2026-06-16T00:00:00.000Z'
  const folder: Folder = {
    createdAt: now,
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    id: 'folder_1',
    name: 'Projects',
    parentFolderId: null,
    permissions,
    updatedAt: now,
    workspaceId: 'workspace_1',
  }
  const note: NoteMetadata = {
    createdAt: now,
    deletedAt: null,
    deletedBy: null,
    favorite: false,
    id: 'note_1',
    locked: false,
    name: 'Roadmap',
    parentFolderId: 'folder_1',
    permissions,
    updatedAt: now,
    workspaceId: 'workspace_1',
  }
  const file: FileAsset = {
    createdAt: now,
    createdByAgentId: null,
    createdByUserId: 'user_1',
    deletedAt: null,
    favorite: false,
    id: 'file_1',
    kind: 'document',
    mimeType: 'text/csv',
    name: 'budget.csv',
    parentFolderId: 'folder_1',
    path: 'Projects / budget.csv',
    permissions,
    size: 128,
    state: 'ready',
    updatedAt: now,
    workspaceId: 'workspace_1',
  }

  return {
    files: [file],
    folders: [folder],
    notes: [note],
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
