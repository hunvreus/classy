import { Command, Keyboard } from '@/components/icons'
import { useEffect, useState } from 'react'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ReadFeedback } from '@/components/read-feedback'
import { SearchInput } from '@/components/search-field'
import { Kbd } from '@/components/ui/kbd'
import { useSidebar } from '@/components/ui/sidebar'
import { isApplePlatform } from '@/lib/editor/modifiers'
import { matchesShortcut, shortcutAvailable, shortcutLabel, shortcuts, type Shortcut } from '@/lib/editor/shortcuts'

import { desktop } from '@/lib/desktop'

export const ShortcutsIcon = isApplePlatform() ? Command : Keyboard

export function ShortcutHint({ id }: { id: Shortcut }) {
  return <Kbd aria-hidden="true" className="ml-auto">{shortcutLabel(id)}</Kbd>
}

function isControl(event: KeyboardEvent) {
  return event.target instanceof Element && event.target.closest(
    'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="menu"], [contenteditable="true"]:not(.cm-content)',
  )
}

export function useWorkspaceShortcut(id: Shortcut, action?: () => void) {
  useEffect(() => {
    if (!action) return
    // Let CodeMirror consume the link shortcut before falling back to search.
    const capture = id !== 'search'
    function handle(event: KeyboardEvent) {
      if (!matchesShortcut(event, id) || isControl(event)) return
      event.preventDefault()
      if (!event.repeat) action?.()
    }
    window.addEventListener('keydown', handle, capture)
    return () => window.removeEventListener('keydown', handle, capture)
  }, [id, action])
}

export function WorkspaceShortcuts({ onSearch, onHelp, onNewNote }: {
  onSearch: () => void
  onHelp: () => void
  onNewNote?: () => void
}) {
  const { toggleSidebar } = useSidebar()
  useWorkspaceShortcut('sidebar', toggleSidebar)
  useWorkspaceShortcut('help', onHelp)
  useWorkspaceShortcut('search', onSearch)
  useWorkspaceShortcut('newNote', onNewNote)
  useEffect(() => {
    if (!onNewNote) return
    const create = () => {
      if (!document.querySelector('[role=dialog], [role=alertdialog]')) onNewNote()
    }
    window.addEventListener('classy-new-note', create)
    return () => window.removeEventListener('classy-new-note', create)
  }, [onNewNote])
  return null
}

const ids = Object.keys(shortcuts) as Shortcut[]
const groups = [...new Set(ids.map(id => shortcuts[id].group))]

export function ShortcutsDialog({ onOpenChange, local = false }: { onOpenChange: (open: boolean) => void; local?: boolean }) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = ids.filter(id => {
    if (!shortcutAvailable(id)) return false
    const { label, key, group } = shortcuts[id]
    if (local && id === 'comment') return false
    if ((group === 'Local files' || id === 'preferences' || id === 'newNote') && !local && !desktop()?.classyLocal) return false
    return [label, group, key, shortcutLabel(id)].some(value => value.toLowerCase().includes(term))
  })

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>{shortcutLabel('search')} opens search or edits a link on selected text.</DialogDescription>
        </DialogHeader>
        <SearchInput aria-label="Search shortcuts" placeholder="Search shortcuts…" value={query}
          onChange={event => setQuery(event.target.value)} />
        <div className="divide-y overflow-y-auto scrollbar scrollbar-thin">
          {groups.map(group => {
            const items = matches.filter(id => shortcuts[id].group === group)
            if (!items.length) return null
            return (
              <section key={group} className="py-3 first:pt-0 last:pb-0">
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">{group}</h3>
                <dl>
                  {items.map(id => (
                    <div key={id} className="flex items-center justify-between gap-2 py-1 text-[13px]">
                      <dt>{shortcuts[id].label}</dt>
                      <dd><Kbd className="min-w-9 px-1.5">{shortcutLabel(id)}</Kbd></dd>
                    </div>
                  ))}
                </dl>
              </section>
            )
          })}
          {!matches.length && <ReadFeedback emptyTitle="No matching shortcuts" />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
