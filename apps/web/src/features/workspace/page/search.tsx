import { FileText, Folder as FolderIcon, Loader2 as LoaderCircle } from '@/components/icons'
import { useQuery } from '@tanstack/react-query'
import { ReadFeedback } from '@/components/read-feedback'
import { CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import { SearchDialog, SearchResultLabel, useSearch } from '../search-dialog'
import type { SearchCommand } from '../search-commands'
import { searchWorkspace, type WorkspaceSearchItem } from '@/lib/workspace/api'
import { folderPathLookup } from '@/lib/workspace/display'
import { queryKeys } from '@/lib/query'
import type { Folder, NoteMetadata } from '@/lib/workspace/types'

type WorkspaceSearchProps = {
  commands?: SearchCommand[]
  folders: Array<Folder>
  notes: Array<NoteMetadata>
  onOpenChange: (open: boolean) => void
  onSelectFolder: (folderId: string) => void
  onSelectNote: (noteId: string) => void
  open: boolean
  workspaceHandle: string
  workspaceId: string
}

type SearchItem = WorkspaceSearchItem

type SearchGroup = {
  heading: string
  items: Array<SearchItem>
}

export function WorkspaceSearch({
  commands = [],
  folders,
  notes,
  onOpenChange,
  onSelectFolder,
  onSelectNote,
  open,
  workspaceHandle,
  workspaceId,
}: WorkspaceSearchProps) {
  const search = useSearch(open, commands)
  const { trimmedQuery, debouncedQuery, commandsOnly, matches } = search
  const searchQuery = useQuery({
    enabled: open && !commandsOnly && Boolean(debouncedQuery),
    queryFn: () => searchWorkspace(workspaceId, debouncedQuery, 25),
    queryKey: queryKeys.search(workspaceId, debouncedQuery),
  })
  const loading = Boolean(trimmedQuery) && (debouncedQuery !== trimmedQuery || searchQuery.isPending)
  const searchItems = searchQuery.data?.items ?? []
  const defaultGroups = trimmedQuery ? [] : groupRecentItems(notes, folders)

  return (
    <SearchDialog
      search={search}
      title="Search"
      description="Search notes and folders."
      placeholder="Search notes and folders or type > for actions…"
      onOpenChange={onOpenChange}
      onKeyDown={event => handleCommandKeyDown(event, onOpenChange)}
    >
      {!trimmedQuery && defaultGroups.length === 0 && !matches.length ? (
        <CommandEmpty className="text-muted-foreground">No notes or folders yet</CommandEmpty>
      ) : null}
      {trimmedQuery && loading ? (
        <CommandEmpty className="flex items-center justify-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" />
          Searching...
        </CommandEmpty>
      ) : null}
      {trimmedQuery && !loading && searchQuery.isError && <ReadFeedback query={searchQuery} />}
      {trimmedQuery &&
      !loading &&
      searchQuery.isSuccess &&
      searchItems.length === 0 &&
      !matches.length ? (
        <CommandEmpty className="text-muted-foreground">No matching notes or folders</CommandEmpty>
      ) : null}
      {trimmedQuery && !loading && searchItems.length > 0 ? (
        <CommandGroup heading={`Search results (${searchItems.length})`}>
          {searchItems.map((item) => (
            <SearchResultItem
              item={item}
              key={`${item.type}:${item.item.id}`}
              onOpenChange={onOpenChange}
              onSelectFolder={onSelectFolder}
              onSelectNote={onSelectNote}
              workspaceHandle={workspaceHandle}
            />
          ))}
        </CommandGroup>
      ) : null}
      {!trimmedQuery
        ? defaultGroups.map((group) => (
            <CommandGroup heading={group.heading} key={group.heading}>
              {group.items.map((item) => (
                <SearchResultItem
                  item={item}
                  key={`${item.type}:${item.item.id}`}
                  onOpenChange={onOpenChange}
                  onSelectFolder={onSelectFolder}
                  onSelectNote={onSelectNote}
                  workspaceHandle={workspaceHandle}
                />
              ))}
            </CommandGroup>
          ))
        : null}
    </SearchDialog>
  )
}

function SearchResultItem({
  item,
  onOpenChange,
  onSelectFolder,
  onSelectNote,
  workspaceHandle,
}: {
  item: SearchItem
  onOpenChange: (open: boolean) => void
  onSelectFolder: (folderId: string) => void
  onSelectNote: (noteId: string) => void
  workspaceHandle: string
}) {
  const name = item.item.name
  const subtitle = item.path || (item.type === 'folder' ? 'Folder' : null)
  const href = getItemHref(item, workspaceHandle)

  return (
    <CommandItem
      className="items-start gap-1.5 text-subtle-foreground data-selected:text-foreground"
      data-href={href}
      keywords={[name, item.path]}
      onMouseDown={(event) => {
        if (!event.metaKey) return
        event.preventDefault()
        event.stopPropagation()
        openSearchItem(href)
        onOpenChange(false)
      }}
      onSelect={() => {
        if (isOpeningInNewTab(href)) return

        onOpenChange(false)
        if (item.type === 'folder') {
          onSelectFolder(item.item.id)
        } else {
          onSelectNote(item.item.id)
        }
      }}
      onClick={(event) => {
        if (isOpeningInNewTab(href)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      value={`${item.type}:${item.item.id}`}
    >
      <SearchResultLabel icon={item.type === 'folder' ? <FolderIcon /> : <FileText />} name={name} subtitle={subtitle} />
    </CommandItem>
  )
}

function handleCommandKeyDown(event: React.KeyboardEvent, onOpenChange: (open: boolean) => void) {
  if (!event.metaKey || event.key !== 'Enter') return

  const selectedItem = event.currentTarget.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]')
  const href = selectedItem?.dataset.href
  if (!href) return

  event.preventDefault()
  openSearchItem(href)
  onOpenChange(false)
}

function openSearchItem(href: string) {
  openingInNewTabHref = href
  window.open(href, '_blank', 'noopener,noreferrer')
  window.focus()
  window.setTimeout(() => {
    if (openingInNewTabHref === href) {
      openingInNewTabHref = null
    }
  }, 0)
}

let openingInNewTabHref: string | null = null

function isOpeningInNewTab(href: string) {
  return openingInNewTabHref === href
}

function groupRecentItems(notes: Array<NoteMetadata>, folders: Array<Folder>): Array<SearchGroup> {
  const groups: Array<SearchGroup> = [
    { heading: 'Today', items: [] },
    { heading: 'Yesterday', items: [] },
    { heading: 'Past week', items: [] },
    { heading: 'Past 30 days', items: [] },
    { heading: 'Others', items: [] },
  ]
  const buckets = recentBuckets()

  for (const item of sortRecentItems(notes, folders)) {
    const time = Date.parse(item.item.updatedAt)
    if (time >= buckets.today) {
      groups[0].items.push(item)
    } else if (time >= buckets.yesterday) {
      groups[1].items.push(item)
    } else if (time >= buckets.pastWeek) {
      groups[2].items.push(item)
    } else if (time >= buckets.past30Days) {
      groups[3].items.push(item)
    } else {
      groups[4].items.push(item)
    }
  }

  return groups.filter((group) => group.items.length > 0)
}

function sortRecentItems(notes: Array<NoteMetadata>, folders: Array<Folder>) {
  const pathFor = folderPathLookup(folders)
  return [
    ...notes.map((item): SearchItem => ({ type: 'note', item, path: pathFor(item.parentFolderId) })),
    ...folders.map((item): SearchItem => ({ type: 'folder', item, path: pathFor(item.parentFolderId) })),
  ].sort((left, right) => Date.parse(right.item.updatedAt) - Date.parse(left.item.updatedAt))
}

function recentBuckets() {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 24 * 60 * 60 * 1000

  return {
    today,
    yesterday: today - day,
    pastWeek: today - 7 * day,
    past30Days: today - 30 * day,
  }
}

function getItemHref(item: SearchItem, workspaceHandle: string) {
  if (item.type === 'folder') {
    return `/${workspaceHandle}/folders/${item.item.id}`
  }

  return `/${workspaceHandle}/notes/${item.item.id}`
}
