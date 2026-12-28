import {
  Copy, Download, FileEmpty, Folder, FolderInput, Laptop, Link, Lock, LockOpen, Moon,
  PencilEdit, Settings, Share, Star, StarOff, Sun, Trash2, type IconComponent,
} from '@/components/icons'
import { shortcutAvailable, shortcuts, type Shortcut } from '@/lib/editor/shortcuts'
import type { Theme } from '@/lib/theme'
import type { NoteMetadata } from '@/lib/workspace/types'
import type { NoteActionHandlers } from './notes/actions'

export type SearchCommand = {
  icon: IconComponent
  label: string
  run: () => void
  shortcut?: Shortcut
  keywords?: string
}

function openCommands() {
  if (!shortcutAvailable('openFolder')) {
    return [{ id: 'openFile', action: 'file', Icon: Folder, keywords: 'open files open folders' }] as const
  }
  return [
    { id: 'openFile', action: 'file', Icon: FileEmpty, keywords: 'open files' },
    { id: 'openFolder', action: 'folder', Icon: Folder, keywords: 'open folders' },
  ] as const
}

export const newNoteCommand = { id: 'newNote', action: 'newNote', Icon: PencilEdit } as const
export function localCommands() {
  return [newNoteCommand, ...openCommands()]
}

export function desktopCommands(open: (action: 'file' | 'folder') => void, preferences: () => void): SearchCommand[] {
  return [
    { icon: Settings, label: shortcuts.preferences.label, run: preferences, shortcut: 'preferences', keywords: 'settings' },
    ...openCommands().map(({ id, Icon, action, keywords }) => ({
      icon: Icon, label: shortcuts[id].label, run: () => open(action), shortcut: id, keywords,
    })),
  ]
}

export function themeCommands(setTheme: (theme: Theme) => void): SearchCommand[] {
  return (['light', 'dark', 'system'] as const).map(theme => ({
    icon: theme === 'light' ? Sun : theme === 'dark' ? Moon : Laptop,
    label: 'Use ' + theme + ' theme',
    run: () => setTheme(theme),
  }))
}

export function noteCommands(note: NoteMetadata, actions: NoteActionHandlers) {
  const commands: SearchCommand[] = []
  const add = (icon: IconComponent, label: string, run: (note: NoteMetadata) => void) =>
    commands.push({ icon, label, run: () => run(note) })

  const { permissions, favorite, locked } = note
  if (permissions.canFavorite) add(favorite ? StarOff : Star, favorite ? 'Unfavorite' : 'Favorite', actions.onToggleFavorite)
  if (permissions.canShare) add(Share, 'Share', actions.onShare)
  if (actions.onDownload) add(Download, 'Export note', actions.onDownload)
  add(Link, 'Copy note URL', actions.onCopyUrl)
  if (permissions.canDuplicate) add(Copy, 'Duplicate note', actions.onDuplicate)
  if (permissions.canMove) add(FolderInput, 'Move note', actions.onMove)
  if (permissions.canLock) add(locked ? LockOpen : Lock, locked ? 'Unlock note' : 'Lock note', actions.onLock)
  if (permissions.canDelete) add(Trash2, 'Move note to trash', actions.onDelete)
  return commands
}
