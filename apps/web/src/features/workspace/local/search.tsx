import { useEffect, useState } from 'react'
import { Folder, Loader2 } from '@/components/icons'
import { useTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import { shortcuts } from '@/lib/editor/shortcuts'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { desktopCommands, newNoteCommand, themeCommands } from '../search-commands'
import { SearchDialog, SearchResultLabel, useSearch } from '../search-dialog'
import { ShortcutsIcon } from '../shortcuts'
import { findInFolders, type LocalMatch } from './search-files'
import type { LocalFiles } from './use-local-files'

function useMatches({ roots, disk }: LocalFiles, term: string, ready: boolean) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ term: string; items: LocalMatch[]; busy: boolean; incomplete: boolean }>()
  const nested = !!term && !!roots?.length
  useEffect(() => {
    if (!nested || !ready || !roots) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    void findInFolders(disk, roots, term, controller.signal, state => setResult({ term, ...state }))
    return () => controller.abort()
  }, [roots, disk, term, ready, nested, attempt])
  const current = result?.term === term ? result : undefined
  const matches: LocalMatch[] = (roots ?? [])
    .filter(item => item.name.toLowerCase().includes(term))
    .map(entry => ({ entry, parents: [] }))
  return {
    matches: matches.concat(current?.items ?? []),
    busy: current?.busy ?? nested,
    incomplete: current?.incomplete,
    retry: () => { setResult(undefined); setAttempt(value => value + 1) },
  }
}

export function LocalSearch({ local, close, settings, help }: {
  local: LocalFiles
  close: () => void
  settings: () => void
  help: () => void
}) {
  const { setTheme } = useTheme()
  const search = useSearch(true, [
    { icon: ShortcutsIcon, label: shortcuts.help.label, run: help, shortcut: 'help' },
    { icon: newNoteCommand.Icon, label: shortcuts.newNote.label, run: () => void local.newNote(), shortcut: 'newNote' },
    ...desktopCommands(local.pick, settings),
    ...themeCommands(setTheme),
  ])
  const term = search.commandsOnly ? '' : search.trimmedQuery.toLowerCase()
  const { matches, busy, incomplete, retry } = useMatches(local, term, search.trimmedQuery === search.debouncedQuery)
  const loading = busy || local.refreshing || (!local.roots && !local.failure)
  return (
    <SearchDialog
      search={search}
      title="Search local files"
      description="Find files by name or text, or choose an action."
      placeholder="Search names and note contents or type > for actions…"
      onOpenChange={open => { if (!open) close() }}
    >
      {!loading && !local.failure && !incomplete && !matches.length && !search.matches.length && (
        <CommandEmpty className="text-muted-foreground">No matches</CommandEmpty>
      )}
      {matches.length > 0 && (
        <CommandGroup heading={term ? `Search results (${matches.length})` : 'Files and folders'}>
          {matches.map(({ entry, parents, content }) => (
            <CommandItem
              className="items-start gap-1.5 text-subtle-foreground data-selected:text-foreground"
              key={entry.id}
              value={entry.id}
              disabled={local.busy}
              onSelect={() => { close(); void local.select(entry, parents) }}
            >
              <SearchResultLabel
                icon={entry.folder ? <Folder /> : <WorkspaceEntryIcon name={entry.name} />}
                name={entry.name}
                subtitle={[content && 'In contents', parents.map(parent => parent.name).join(' / ')].filter(Boolean).join(' · ') || (entry.folder ? 'Folder' : null)}
              />
            </CommandItem>
          ))}
        </CommandGroup>
      )}
      {loading ? (
        <p role="status" className="flex items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Searching local files…
        </p>
      ) : (local.failure || incomplete) && (
        <div role="status" className="flex items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
          {local.failure || 'Some items couldn’t be searched. Content search covers text and Markdown files up to 2 MB.'}
          <Button size="xs" variant="outline" onClick={local.failure ? local.refresh : retry}>Retry</Button>
        </div>
      )}
    </SearchDialog>
  )
}
