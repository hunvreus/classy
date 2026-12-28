import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ArrowDownUp, CloudUpload, Copy, Folder, FolderPlus, Loader2, Minus, PencilEdit, RotateCcw } from '@/components/icons'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { copyToClipboard } from '../notes/export'
import { useLocalPath } from './use-local-path'
import { OpenItems } from './open'
import { Chevron, ResourceActionsMenu, ResourceRow } from '../sidebar/resource-row'
import { RenameRow } from '../sidebar/rename'
import { preserveInputFocus, SectionHeader, SectionMenu } from '../sidebar/section'
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import {
  DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Button } from '@/components/ui/button'
import type { LocalFiles } from './use-local-files'
import { diskMessage, revealLabel, type Entry } from './files'

export function LocalDrop({
  local,
  children,
  className,
}: {
  local: LocalFiles
  children: ReactNode
  className?: string
}) {
  const [over, setOver] = useState(false)
  function accept(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return false
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    return true
  }
  return (
    <div
      className={className}
      data-local-drop=""
      onDragOverCapture={(event) => {
        if (accept(event)) setOver(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDropCapture={(event) => {
        setOver(false)
        if (!accept(event)) return
        local.pick('drop')
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-md border border-ring bg-background/95 text-sm font-medium">
          Open locally
        </div>
      )}
    </div>
  )
}

function FileError({ error, pending, retry }: { error: string; pending: boolean; retry: () => void }) {
  return (
    <div className="flex min-h-8 items-center gap-2 px-2 py-1 text-xs text-muted-foreground" aria-busy={pending}>
      <span className="min-w-0 flex-1" role="status">{error}</span>
      <Button type="button" size="sm" variant="outline" onClick={retry} disabled={pending} className="w-16">
        {pending ? <><Loader2 className="animate-spin" /><span className="sr-only">Retrying…</span></> : 'Retry'}
      </Button>
    </div>
  )
}

export function LocalActions({ local, entry, menu, loading, onNewFolder }: {
  local: LocalFiles
  entry: Entry
  menu: 'sidebar' | 'context' | 'document'
  loading?: boolean
  onNewFolder?: () => void
}) {
  const Action = menu === 'context' ? ContextMenuItem : DropdownMenuItem
  const Separator = menu === 'context' ? ContextMenuSeparator : DropdownMenuSeparator
  const disabled = local.busy || loading
  const path = useLocalPath(local.disk, entry.id, local.refreshed)
  return (
    <>
      {entry.folder && onNewFolder && (
        <>
          <Action disabled={disabled} onSelect={() => void local.newNote(entry)}><PencilEdit /> New note</Action>
          <Action disabled={disabled} onSelect={onNewFolder}><FolderPlus /> New folder</Action>
          <Separator />
        </>
      )}
      {!entry.folder && <Action disabled={disabled} onSelect={() => void local.relocate(entry)}>
        <PencilEdit /> Rename or move…
      </Action>}
      <Action disabled={disabled} onSelect={() => local.reveal(entry)}>
        <Folder /> {revealLabel()}
      </Action>
      <Action disabled={disabled || !path} onSelect={() => { if (path) void copyToClipboard(path, 'Path copied') }}>
        <Copy /> Copy path
      </Action>
      {!entry.folder && (
        <Action disabled={disabled || local.dirty} onSelect={() => local.setCopy(entry)}>
          <CloudUpload /> Copy to workspace…
        </Action>
      )}
      {menu !== 'document' && entry.id === entry.root && (
        <>
          <Separator />
          <Action disabled={disabled} onSelect={() => local.remove(entry)}>
            <Minus /> Remove from sidebar
          </Action>
        </>
      )}
    </>
  )
}

function NewFolder({ create, cancel, parent }: {
  create: (name: string) => Promise<void>
  cancel: () => void
  parent: Entry
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()
  const pending = useRef(false)
  async function submit() {
    if (pending.current) return false
    if (!name.trim()) {
      cancel()
      return true
    }
    pending.current = true
    try {
      await create(name)
      cancel()
      return true
    } catch (error) {
      setError(diskMessage(error))
      return false
    } finally {
      pending.current = false
    }
  }
  return (
    <SidebarMenuItem>
      <RenameRow kind="folder"
        id={parent.id} treeId="local" nested open={false} value={name} error={error}
        onChange={value => { setName(value); setError(undefined) }}
        onSubmit={submit} onCancel={cancel}
      />
    </SidebarMenuItem>
  )
}

function Item({ local, entry, parents }: { local: LocalFiles; entry: Entry; parents: Entry[] }) {
  const button = useRef<HTMLButtonElement>(null)
  const [showPath, setShowPath] = useState(false)
  const path = useLocalPath(local.disk, showPath ? entry.id : undefined, local.refreshed)
  const reading = local.slowRead?.id === entry.id
  const [children, setChildren] = useState<Entry[]>()
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<string>()
  async function expand() {
    setLoading(true)
    try {
      const contents = await local.disk.children(entry.id)
      setFailure(undefined)
      if (contents) setChildren(contents)
    } catch (error) {
      setFailure(diskMessage(error))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    const target = local.selection
    if (!target) return
    const selected = target.entry.id === entry.id
    if (selected) button.current?.scrollIntoView({ block: 'nearest' })
    if (!entry.folder || loading) return
    if (selected && !children) return void expand()
    // A search result may have appeared on disk after this folder was expanded.
    const index = target.parents.findIndex(parent => parent.id === entry.id)
    if (index < 0) return
    const next = target.parents[index + 1] ?? target.entry
    if (!children?.some(child => child.id === next.id)) void expand()
  }, [local.selection])

  function newFolder() {
    setCreating(true)
    if (!children) void expand()
  }

  function open() {
    if (!entry.folder) return local.select(entry, parents)
    if (children) return setChildren(undefined)
    return expand()
  }

  return (
    <SidebarMenuItem>
      <ResourceRow>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <SidebarMenuButton
              ref={button}
              className="pr-8 text-subtle-foreground disabled:opacity-100 md:h-7.5"
              isActive={(local.opening ?? local.active?.entry)?.id === entry.id}
              disabled={loading || local.busy}
              aria-expanded={entry.folder ? !!children : undefined}
              aria-busy={loading || local.opening?.id === entry.id}
              onClick={() => void open()}
              onPointerEnter={() => setShowPath(true)}
              onFocus={() => setShowPath(true)}
              title={path ?? entry.name}
            >
              {loading || reading ? <Loader2 className="animate-spin" /> : entry.folder ? <Chevron open={!!children} /> : <WorkspaceEntryIcon name={entry.name} />}
              <span className="truncate">{entry.name}</span>
            </SidebarMenuButton>
          </ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={preserveInputFocus} className="w-max whitespace-nowrap">
            <LocalActions local={local} entry={entry} menu="context" loading={loading} onNewFolder={newFolder} />
          </ContextMenuContent>
        </ContextMenu>
        <ResourceActionsMenu label={'Actions for ' + entry.name}>
          <DropdownMenuContent align="start" onCloseAutoFocus={preserveInputFocus} className="w-max min-w-44 whitespace-nowrap">
            <LocalActions local={local} entry={entry} menu="sidebar" loading={loading} onNewFolder={newFolder} />
          </DropdownMenuContent>
        </ResourceActionsMenu>
      </ResourceRow>
      {loading && !failure && <span role="status" className="sr-only">Reading folder…</span>}
      {failure && <FileError error={failure} pending={loading} retry={expand} />}
      {children && (
        <div className="ml-4 border-l pl-1">
          {!creating && !children.length && <span className="px-2 text-xs text-muted-foreground">Empty folder</span>}
          <SidebarMenu>
            {creating && (
              <NewFolder parent={entry} cancel={() => setCreating(false)}
                create={name => local.createFolder(entry, parents, name)} />
            )}
            {children.map((child) => (
              <Item key={child.id} local={local} entry={child} parents={[...parents, entry]} />
            ))}
          </SidebarMenu>
        </div>
      )}
    </SidebarMenuItem>
  )
}

function OpenMenu({ local }: { local: LocalFiles }) {
  return (
    <SectionMenu add label="Open local files" disabled={local.busy}>
      <OpenItems local={local} />
    </SectionMenu>
  )
}

export function LocalSidebar({ local }: { local: LocalFiles }) {
  const section = local.section
  const roots = section.sort === 'name'
    ? local.roots?.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    : local.roots
  return (
    <LocalDrop local={local} className="relative">
      <SidebarGroup>
        <SidebarMenu className="gap-0.5">
          <SectionHeader title="Files and folders" add={<OpenMenu local={local} />}>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ArrowDownUp /> Sort by: {section.sort === 'name' ? 'Name' : 'Order added'}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44">
                <DropdownMenuRadioGroup value={section.sort} onValueChange={sort => {
                  if (sort === 'name' || sort === 'added') section.update(sort)
                }}>
                  <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="added">Order added</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onSelect={() => void local.refresh()} disabled={local.busy}>
              <RotateCcw /> Refresh
            </DropdownMenuItem>
          </SectionHeader>
          {local.failure ? (
            <SidebarMenuItem>
              <FileError error={local.failure} pending={local.refreshing} retry={local.refresh} />
            </SidebarMenuItem>
          ) : !roots ? (
            <SidebarMenuItem role="status" className="px-2 py-1.5 text-xs text-muted-foreground">Loading local files…</SidebarMenuItem>
          ) : !roots.length && (
            <SidebarMenuItem className="px-2 py-1.5 text-xs text-muted-foreground">Drop files or folders here</SidebarMenuItem>
          )}
          {roots?.map(item => <Item key={item.id + local.refreshed} entry={item} local={local} parents={[]} />)}
        </SidebarMenu>
      </SidebarGroup>
    </LocalDrop>
  )
}
