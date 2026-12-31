import { useEffect, useReducer, useRef, type ReactNode } from 'react'
import type { DocumentFormat } from "../notes/document-download"
import { Download, Search, Ellipsis, MessageSquareText, PanelRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuItem, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { shortcutLabel } from '@/lib/editor/shortcuts'
import { cn } from '@/lib/utils'
import { formatUpdated } from '@/lib/workspace/utils'
import { useWorkspaceShortcut } from '../shortcuts'
import { DocumentHeaderRow } from './document-header-row'
import { NoteModeToggle } from './note-mode'

type Actions = { find?: () => void; download?: (format: DocumentFormat) => void; properties?: () => void; label: string; items: ReactNode; disabled?: boolean }

export type DocumentHeaderOptions = {
  filename?: string | null
  title?: string
  folderPath?: string
  back?: ReactNode
  notice?: ReactNode
  tools?: ReactNode
  updatedAt?: string | null
  statsLabel?: string | null
  mode?: { visual: boolean; onChange: (visual: boolean) => void }
  commentCount?: number
  actions?: Actions
  save?: { disabled: boolean; onClick: () => void }
}

type Props = DocumentHeaderOptions & {
  withBorder: boolean
  details?: { open: boolean; toggle: () => void; showUpdated?: () => void; showComments?: () => void }
}

function Updated({ at, onClick }: { at: string; onClick?: () => void }) {
  const [, refresh] = useReducer(value => value + 1, 0)
  const now = Date.now()
  const label = formatUpdated(at, now)
  useEffect(() => {
    if (!label) return
    const nextMinute = 60_000 - Math.max(0, now - Date.parse(at)) % 60_000
    const timer = window.setTimeout(refresh, nextMinute)
    return () => window.clearTimeout(timer)
  }, [at, now, label])
  if (!label) return null
  return (
    <Button
      className="max-w-28 min-w-0 px-1.5 text-muted-foreground hover:text-foreground sm:max-w-none @max-xl:hidden"
      disabled={!onClick}
      onClick={onClick}
      size="sm"
      type="button"
      variant="ghost"
    >
      <time className="min-w-0 truncate" dateTime={at}>Updated {label}</time>
    </Button>
  )
}

function DocumentActions({ label, items, disabled, properties, find, download }: Actions) {
  const afterClose = useRef<(() => void) | undefined>(undefined)
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button
          aria-label={label} size="icon-sm" variant="ghost"
          className="text-muted-foreground hover:text-foreground"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-36 whitespace-nowrap"
        onCloseAutoFocus={event => {
          const action = afterClose.current
          if (!action) return
          afterClose.current = undefined
          event.preventDefault()
          action()
        }}
      >
        {find && <DropdownMenuItem onSelect={() => { afterClose.current = find }}>
          <Search /> Find in note
        </DropdownMenuItem>}
        {download && <DropdownMenuSub>
          <DropdownMenuSubTrigger><Download /> Download</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={() => download('markdown')}>Markdown</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => download('html')}>HTML</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => download('print')}>Print / Save as PDF…</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>}
        {properties && <DropdownMenuItem inset onSelect={() => { afterClose.current = properties }}>
          Add property
        </DropdownMenuItem>}
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function DocumentHeader({
  filename, title, folderPath, back, notice, withBorder, tools,
  updatedAt, statsLabel, mode, commentCount, actions, details, save,
}: Props) {
  useWorkspaceShortcut('details', details?.toggle)
  const toggle = details && (
    <Button
      aria-label={details.open ? 'Close details' : 'Open details'}
      className="text-muted-foreground hover:text-foreground"
      title={`Toggle details panel (${shortcutLabel('details')})`}
      onClick={details.toggle}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <PanelRight />
    </Button>
  )

  return (
    <header className={cn(
      'z-10 shrink-0 bg-background',
      withBorder ? '-mb-px border-b' : 'border-transparent',
    )}>
      <DocumentHeaderRow details={toggle} leading={
        <>
          <SidebarTrigger
            title={`Toggle sidebar (${shortcutLabel('sidebar')})`}
            className="text-muted-foreground hover:text-foreground"
          />
          {filename && folderPath && (
            <div className="hidden min-w-0 max-w-[45%] items-center gap-2 pl-1 text-[13px] text-muted-foreground @2xl:flex" title={folderPath}>
              <span className="truncate">{folderPath.split('/').at(-1)}</span>
              <span aria-hidden="true" className="opacity-50">/</span>
            </div>
          )}
          {filename && <h1 className="min-w-0 truncate px-1 text-sm font-medium text-muted-foreground" title={title ?? filename}>{filename}</h1>}
          {back}
        </>
      }>
        {tools}
        {updatedAt && <Updated at={updatedAt} onClick={details?.showUpdated} />}
        {statsLabel && (
          <span className={cn(
            'hidden max-w-28 truncate px-1 text-xs tabular-nums text-muted-foreground @2xl:inline-block lg:max-w-48',
            back && 'opacity-50',
          )}>{statsLabel}</span>
        )}
        {mode && <NoteModeToggle {...mode} />}
        {commentCount !== undefined && (
          <Button
            className="relative text-muted-foreground hover:text-foreground"
            data-comments-menu
            disabled={!details?.showComments}
            onClick={details?.showComments}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <MessageSquareText />
            {commentCount > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-editor-caret ring-2 ring-background" />}
            <span className="sr-only">Comments</span>
          </Button>
        )}
        {actions && <DocumentActions {...actions} />}
        {save && <Button type="button" size="sm" {...save}>Save</Button>}
      </DocumentHeaderRow>
      {notice}
    </header>
  )
}
