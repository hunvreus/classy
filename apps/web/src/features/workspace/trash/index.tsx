import { useCallback, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Ellipsis, Folder as FolderIcon, PanelLeft, Trash2, Undo2 } from '@/components/icons'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { EmptyIllustration } from '@/features/workspace/empty-illustration'
import { ReadFeedback, type ReadState } from '@/components/read-feedback'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SearchInput } from '@/components/search-field'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import type { Note, TrashItem } from '@/lib/workspace/types'
import {
  loadWorkspaceTrash,
  permanentlyDeleteFolder,
  permanentlyDeleteWorkspaceFile,
  permanentlyDeleteNote,
  restoreWorkspaceFile,
  restoreFolder,
  restoreNote,
} from '@/lib/workspace/api'
import { queryKeys } from '@/lib/query'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { toast } from 'sonner'

type UseWorkspaceTrashOptions = {
  enabled: boolean
  fallbackNoteId: string | null
  onSelectNotePath?: (noteId: string | null, options?: { replace?: boolean }) => void
  onFileDeleted?: (id: string) => void
  routeNoteId?: string | null
  setRouteNote?: Dispatch<SetStateAction<Note | null>>
  workspaceId: string | null
}

export type WorkspaceTrashController = ReturnType<typeof useWorkspaceTrash>

export function useWorkspaceTrash({
  enabled,
  fallbackNoteId,
  onSelectNotePath,
  onFileDeleted,
  routeNoteId,
  setRouteNote,
  workspaceId,
}: UseWorkspaceTrashOptions) {
  const queryClient = useQueryClient()
  const trashQuery = useQuery({
    enabled: enabled && Boolean(workspaceId),
    queryFn: async () => {
      if (!workspaceId) {
        return []
      }

      return (await loadWorkspaceTrash(workspaceId)).items
    },
    queryKey: queryKeys.trash(workspaceId),
  })
  const items = trashQuery.data ?? []
  const loading =
    enabled &&
    Boolean(workspaceId) &&
    trashQuery.dataUpdatedAt === 0 &&
    !trashQuery.isError

  function removeItem(id: string, item: TrashItem) {
    queryClient.setQueryData<TrashItem[]>(queryKeys.trash(id), current =>
      current?.filter(candidate => candidate.id !== item.id || candidate.kind !== item.kind),
    )
  }

  const restoreMutation = useMutation({
    mutationFn: async ({ item }: { item: TrashItem }) => {
      if (!workspaceId) {
        return
      }

      let restoredNote: Note | null = null
      if (item.kind === 'note') {
        restoredNote = await restoreNote(workspaceId, item.id)
      } else if (item.kind === 'file') {
        await restoreWorkspaceFile(workspaceId, item.id)
      } else {
        await restoreFolder(workspaceId, item.id)
      }

      return { item, restoredNote, workspaceId }
    },
    onError: () => toast.error('Unable to restore.'),
    onSuccess: (result) => {
      if (!result) return
      removeItem(result.workspaceId, result.item)
      if (result.restoredNote) {
        queryClient.setQueryData(queryKeys.note(result.workspaceId, result.restoredNote.id), result.restoredNote)
      }
      if (result.restoredNote && routeNoteId === result.restoredNote.id) {
        setRouteNote?.(result.restoredNote)
      }
      toast.success(`Restored "${result.item.name}".`)
    },
    onSettled: () => {
      if (!workspaceId) return
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.searches(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) })
    },
  })

  const permanentlyDeleteMutation = useMutation({
    mutationFn: async ({ item }: { item: TrashItem }) => {
      if (!workspaceId) {
        return
      }

      if (item.kind === 'note') {
        await permanentlyDeleteNote(workspaceId, item.id)
      } else if (item.kind === 'file') {
        await permanentlyDeleteWorkspaceFile(workspaceId, item.id)
      } else {
        await permanentlyDeleteFolder(workspaceId, item.id)
      }

      return { item, workspaceId }
    },
    onError: () => toast.error('Unable to delete permanently.'),
    onSuccess: (result) => {
      if (!result) return
      removeItem(result.workspaceId, result.item)
      if (result.item.kind === 'note') {
        queryClient.removeQueries({ exact: true, queryKey: queryKeys.note(result.workspaceId, result.item.id) })
      }
      if (result.item.kind === 'file') onFileDeleted?.(result.item.id)
      if (result.item.kind === 'note' && routeNoteId === result.item.id) {
        onSelectNotePath?.(fallbackNoteId, { replace: true })
      }
      toast.success('Deleted permanently.')
    },
    onSettled: () => {
      if (workspaceId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) })
      }
    },
  })

  const restore = useCallback(
    async (item: TrashItem) => {
      await restoreMutation.mutateAsync({ item }).catch(() => undefined)
    },
    [restoreMutation],
  )

  const permanentlyDelete = useCallback(
    async (item: TrashItem) => {
      await permanentlyDeleteMutation.mutateAsync({ item }).catch(() => undefined)
    },
    [permanentlyDeleteMutation],
  )

  return {
    items,
    read: trashQuery,
    loading,
    permanentlyDelete,
    restore,
  }
}

type TrashPageProps = {
  items: Array<TrashItem>
  read: ReadState
  loading: boolean
  onDeletePermanently?: (item: TrashItem) => void
  onRestore: (item: TrashItem) => void
  workspaceHandle: string
}

export function TrashPage({
  items,
  read,
  loading,
  onDeletePermanently,
  onRestore,
  workspaceHandle,
}: TrashPageProps) {
  const [query, setQuery] = useState('')
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleItems = items.filter((item) => {
    return normalizedQuery
      ? `${item.name}\n${item.path}\n${item.preview}`.toLocaleLowerCase().includes(normalizedQuery)
      : true
  })

  return (
    <>
      <div className="sticky top-0 z-10 flex h-11 items-center bg-background px-3">
        <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
      </div>
      <TrashPageLayout
        search={
          <TrashSearchInput
            disabled={loading}
            onChange={setQuery}
            value={query}
          />
        }
      >
        {!loading && (
          <ReadFeedback
            query={read}
            emptyMedia={!normalizedQuery && <EmptyIllustration kind="trash" />}
            emptyTitle={visibleItems.length ? undefined : normalizedQuery ? 'No matching trashed items' : 'Trash is empty'}
          />
        )}
        {loading ? (
          <TrashPageRowsSkeleton />
        ) : (
          <div className="space-y-0.5">
            {visibleItems.map((item) => (
              <TrashRow
                item={item}
                key={`${item.kind}:${item.id}`}
                onDeletePermanently={onDeletePermanently}
                onRestore={onRestore}
                workspaceHandle={workspaceHandle}
              />
            ))}
          </div>
        )}
      </TrashPageLayout>
    </>
  )
}

export function TrashPageSkeletonBody() {
  return (
    <>
      <div className="sticky top-0 z-10 flex h-11 items-center bg-background px-3">
        <div className="flex size-7 items-center justify-center rounded-md text-muted-foreground/35">
          <PanelLeft className="size-4" />
        </div>
      </div>
      <TrashPageLayout search={<TrashSearchInput disabled />}>
        <TrashPageRowsSkeleton />
      </TrashPageLayout>
    </>
  )
}

function TrashPageLayout({ children, search }: { children: ReactNode; search: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 py-6">
      <header className="mb-5">
        <h1 className="text-xl font-semibold">Trash</h1>
      </header>
      {search}
      <div className="min-h-0 flex-1">{children}</div>
    </main>
  )
}

function TrashSearchInput({
  disabled = false,
  onChange,
  value = '',
}: {
  disabled?: boolean
  onChange?: (value: string) => void
  value?: string
}) {
  return (
    <SearchInput
      className="mb-3 transition-[background-color,border-color,color,box-shadow,opacity]"
      disabled={disabled}
      onChange={(event) => onChange?.(event.target.value)}
      placeholder="Search trash..."
      value={value}
    />
  )
}

function TrashPageRowsSkeleton() {
  return (
    <div className="space-y-0.5">
      <TrashSkeletonRow width="w-40" />
      <TrashSkeletonRow width="w-56" />
      <TrashSkeletonRow width="w-32" />
      <TrashSkeletonRow width="w-48" />
    </div>
  )
}

function TrashSkeletonRow({ width }: { width: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md px-2 py-1.5">
      <WorkspaceEntryIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground/35" kind="note" />
      <div className="min-w-0 flex-1">
        <Skeleton className={`h-4 ${width}`} />
      </div>
      <div className="flex size-7 shrink-0 items-center justify-center text-muted-foreground/35">
        <Ellipsis className="size-4" />
      </div>
    </div>
  )
}

function TrashRow({
  item,
  onDeletePermanently,
  onRestore,
  workspaceHandle,
}: {
  item: TrashItem
  onDeletePermanently?: (item: TrashItem) => void
  onRestore: (item: TrashItem) => void
  workspaceHandle: string
}) {
  const itemLabel = trashItemLabel(item)

  return (
    <div className="group flex items-center gap-1 rounded-md pr-1 text-sm hover:bg-accent/60 focus-within:bg-accent/60 has-data-[state=open]:bg-accent/60">
      {item.kind !== 'folder' ? (
        <Link
          aria-label={itemLabel}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
          {...(item.kind === 'file'
            ? { to: '/$workspaceHandle/files/$fileId' as const, params: { fileId: item.id, workspaceHandle } }
            : { to: '/$workspaceHandle/notes/$noteId' as const, params: { noteId: item.id, workspaceHandle } })}
        >
          <TrashItemIcon item={item} />
          <TrashItemText item={item} />
        </Link>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5">
          <TrashItemIcon item={item} />
          <TrashItemText item={item} />
        </div>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button className="text-muted-foreground hover:text-foreground data-[state=open]:bg-accent" aria-label={`Actions for ${item.name}`} size="icon-sm" type="button" variant="ghost">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onRestore(item)}>
            <Undo2 />
            Restore
          </DropdownMenuItem>
          {onDeletePermanently && <><DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onDeletePermanently(item)} variant="destructive">
            <Trash2 />
            Delete
          </DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function TrashItemIcon({ item }: { item: TrashItem }) {
  const className = 'size-4 shrink-0 text-muted-foreground'
  if (item.kind === 'file') {
    return <WorkspaceEntryIcon className={className} name={item.name} kind="file" />
  }
  if (item.kind === 'folder') {
    return <FolderIcon className={className} />
  }
  return <WorkspaceEntryIcon className={className} kind="note" />
}

function TrashItemText({ item }: { item: TrashItem }) {
  const label = trashItemLabel(item)

  return (
    <div className="flex min-w-0 flex-1 flex-col leading-5" title={label}>
      <span className="min-w-0 truncate">
        {item.name}
      </span>
      {item.path ? (
        <span className="min-w-0 truncate text-xs leading-4 text-muted-foreground" title={item.path}>
          {item.path}
        </span>
      ) : null}
    </div>
  )
}

function trashItemLabel(item: TrashItem) {
  return item.path ? `${item.path} / ${item.name}` : item.name
}
