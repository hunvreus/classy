import { useContext, useEffect, useState, type KeyboardEventHandler, type ReactNode } from 'react'
import { Focus, PanelLeft } from '@/components/icons'
import {
  Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut,
} from '@/components/ui/command'
import { useSidebar } from '@/components/ui/sidebar'
import { shortcuts } from '@/lib/editor/shortcuts'
import { ShortcutHint } from './shortcuts'
import type { SearchCommand } from './search-commands'
import { FocusMode } from './sidebars'

export function useSearch(open: boolean, commands: SearchCommand[]) {
  const { toggleSidebar, isMobile } = useSidebar()
  const focus = useContext(FocusMode)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const trimmedQuery = query.trim()
  const commandsOnly = trimmedQuery.startsWith('>')
  const term = trimmedQuery.replace(/^>\s*/, '').toLowerCase()
  const matches = [
    ...commands,
    { icon: PanelLeft, label: shortcuts.sidebar.label, run: toggleSidebar, shortcut: 'sidebar' as const },
    ...(!isMobile && focus ? [{
      icon: Focus, label: 'Toggle focus mode', keywords: 'hide restore sidebars panels',
      run: () => focus.setActive(!focus.active),
    }] : []),
  ].filter((command: SearchCommand) => command.label.toLowerCase().includes(term) || command.keywords?.includes(term))

  useEffect(() => {
    if (!open) setQuery('')
    if (!open || !trimmedQuery || commandsOnly) {
      setDebouncedQuery('')
      return
    }
    const timeout = window.setTimeout(() => setDebouncedQuery(trimmedQuery), 120)
    return () => window.clearTimeout(timeout)
  }, [open, trimmedQuery, commandsOnly])

  return { open, query, setQuery, trimmedQuery, debouncedQuery, commandsOnly, matches }
}

export function SearchDialog({ search, title, description, placeholder, onOpenChange, onKeyDown, children }: {
  search: ReturnType<typeof useSearch>
  title: string
  description: string
  placeholder: string
  onOpenChange: (open: boolean) => void
  onKeyDown?: KeyboardEventHandler
  children: ReactNode
}) {
  const { open, query, setQuery, trimmedQuery, commandsOnly, matches } = search
  const actions = matches.length > 0 && (
    <CommandGroup heading="Actions">
      {matches.map(({ icon: Icon, label, run, shortcut }) => (
        <CommandItem key={label} value={'action:' + label} onSelect={() => { onOpenChange(false); run() }}>
          <Icon className="text-muted-foreground" />
          {label}
          {shortcut && <CommandShortcut className="tracking-normal"><ShortcutHint id={shortcut} /></CommandShortcut>}
        </CommandItem>
      ))}
    </CommandGroup>
  )
  return (
    <CommandDialog
      className="max-h-[calc(200dvh/3-1rem)] sm:max-w-[464px]"
      description={description}
      onOpenChange={onOpenChange}
      open={open}
      title={title}
    >
      <Command onKeyDown={onKeyDown} shouldFilter={false}>
        <CommandInput onValueChange={setQuery} placeholder={placeholder} value={query} />
        <CommandList>
          {trimmedQuery && actions}
          {commandsOnly && !matches.length && <CommandEmpty className="text-muted-foreground">No matching actions</CommandEmpty>}
          {!commandsOnly && children}
          {!trimmedQuery && actions}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}

export function SearchResultLabel({ icon, name, subtitle }: { icon: ReactNode; name: string; subtitle?: string | null }) {
  return (
    <>
      <span className="mt-1 flex size-4 shrink-0 items-center justify-center text-current">{icon}</span>
      <div className="min-w-0">
        <div className="truncate">{name}</div>
        {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
      </div>
    </>
  )
}
