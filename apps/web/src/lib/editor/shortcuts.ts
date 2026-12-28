import { hasPrimaryModifier, isApplePlatform } from './modifiers'

export const shortcuts = {
  find: { label: 'Find in note', key: 'Mod-f', group: 'Editor' },
  search: { label: 'Search and commands', key: 'Mod-k', group: 'Workspace' },
  sidebar: { label: 'Toggle sidebar', key: 'Mod-\\', group: 'Workspace' },
  details: { label: 'Toggle details panel', key: 'Mod-Shift-\\', group: 'Workspace' },
  help: { label: 'Keyboard shortcuts', key: 'Mod-/', group: 'Workspace' },
  preferences: { label: 'Preferences', key: 'Mod-,', group: 'Workspace' },
  newNote: { label: 'New note', key: 'Mod-n', group: 'Workspace' },
  openFile: { get label() { return isApplePlatform() ? 'Open…' : 'Open file…' }, key: 'Mod-o', group: 'Local files' },
  openFolder: { label: 'Open folder…', key: 'Mod-Shift-o', group: 'Local files' },
  saveFile: { label: 'Save', key: 'Mod-s', group: 'Local files' },
  saveAs: { label: 'Save as…', key: 'Mod-Shift-s', group: 'Local files' },
  mode: { label: 'Switch Visual / Markdown', key: 'Mod-Shift-e', group: 'Editor' },
  comment: { label: 'Comment on selection', key: 'Mod-Shift-m', group: 'Editor' },
  property: { label: 'Add property', key: 'Mod-;', group: 'Editor' },
  footnote: { label: 'Insert footnote', key: 'Mod-Shift-f', group: 'Editor' },
  task: { label: 'Toggle task completion', key: 'Mod-Shift-l', group: 'Editor' },
  exit: { label: 'Exit table or code block', key: 'Mod-Enter', group: 'Editor' },
  link: { label: 'Edit link on selection', key: 'Mod-k', group: 'Formatting' },
  bold: { label: 'Bold', key: 'Mod-b', group: 'Formatting' },
  italic: { label: 'Italic', key: 'Mod-i', group: 'Formatting' },
  code: { label: 'Inline code', key: 'Mod-e', group: 'Formatting' },
  strike: { label: 'Strikethrough', key: 'Mod-Shift-x', group: 'Formatting' },
} as const

export type Shortcut = keyof typeof shortcuts

export function shortcutAvailable(id: Shortcut) {
  return id !== 'openFolder' || !isApplePlatform()
}

export function shortcutLabel(id: Shortcut, apple = isApplePlatform()) {
  return shortcuts[id].key.split('-').map(part => {
    if (part === 'Mod') return apple ? '⌘' : 'Ctrl'
    if (part === 'Shift') return apple ? '⇧' : 'Shift'
    if (part === 'Enter') return apple ? '↵' : 'Enter'
    return part.toUpperCase()
  }).join(apple ? '' : '+')
}

export function matchesShortcut(event: KeyboardEvent, id: Shortcut) {
  if (event.defaultPrevented || event.isComposing || event.altKey || !hasPrimaryModifier(event) || !shortcutAvailable(id)) return false
  const key = event.shiftKey && event.key === '|' ? '\\'
    : event.key === 'Enter' ? event.key : event.key.toLowerCase()
  return shortcuts[id].key === `Mod-${event.shiftKey ? 'Shift-' : ''}${key}`
}

// Property controls use a separate React root and their pickers are portaled
// to the document. Only the editor containing the associated field owns them.
export function handleModeShortcut(event: KeyboardEvent, editor: HTMLElement, toggle: () => void) {
  const target = event.target
  if (!(target instanceof HTMLElement) || !matchesShortcut(event, 'mode')) return
  const dialog = target.closest('[role=dialog]')?.id
  const field = dialog && Array.from(editor.querySelectorAll('.cm-properties [aria-controls]'))
    .some(element => element.getAttribute('aria-controls') === dialog)
  if (!field && !(editor.contains(target) && target.closest('.cm-properties, .cm-content'))) return
  event.preventDefault()
  if (event.repeat) return
  toggle()
}
