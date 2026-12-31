import { type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { editorRangeAnchor } from '@/lib/editor/range-rect'
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { parentPathFromPath } from '@/lib/workspace/display'
import { applyInline, validTarget, type InlineRequest } from '@/lib/editor/inline-actions'
import { CloudUpload } from '@/components/icons'
import { formatInternalLink, type LinkFormatOptions } from '@/lib/editor/link-format'
import {
  acceptValueForCategories,
  imageOnlyCategories,
  allowedCategories,
  type AllowedFileCategories,
} from '@/lib/workspace/file-types'
import type { EmbedTarget, WikilinkTarget } from '@/lib/editor/link-format'

export type FilePickerOptions = {
  targets: WikilinkTarget[]
  categories?: Partial<AllowedFileCategories> | null
  format: LinkFormatOptions
}

export function FilePicker({
  request,
  close,
  targets,
  categories,
  format,
}: FilePickerOptions & { request: Extract<InlineRequest, { kind: 'insert' }>; close: () => void }) {
  const { target } = request
  const { view } = target
  const anchor = useMemo(() => editorRangeAnchor(view, target), [view, target])
  function save(markdown: string) {
    const line = target.doc?.lineAt(target.from)
    markdown = (line && target.from > line.from ? '\n' : '') + markdown + '\n'
    if (applyInline(target, markdown)) view.focus()
    close()
  }

  const [busy, setBusy] = useState(false)
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <FilePickerContent targets={targets} categories={categories} imagesOnly={request.mode === 'image'}
        select={item => save(formatInternalLink(item, targets, format))}
        onEscape={() => view.focus()} setBusy={setBusy} busy={busy}
        upload={async files => {
          if (!validTarget(target)) return close()
          if (await request.upload(files, target.from)) {
            view.focus()
            close()
          }
        }} />
    </Popover>
  )
}

export function FilePickerContent({ id, targets, categories, imagesOnly, select, upload, busy, setBusy, onEscape, onLeave, query, pathField, results }: {
  targets: EmbedTarget[]
  categories?: FilePickerOptions['categories']
  imagesOnly: boolean
  select: (item: EmbedTarget) => void
  upload?: (files: File[]) => Promise<void>
  busy: boolean
  setBusy: (busy: boolean) => void
  onEscape?: () => void
  onLeave?: (target: EventTarget | null) => void
  query?: string
  id?: string
  pathField?: RefObject<HTMLTextAreaElement | null>
  results?: RefObject<HTMLDivElement | null>
}) {
  const search = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const multiple = !imagesOnly && !pathField
  const allowed = imagesOnly ? imageOnlyCategories(categories) : allowedCategories(categories)
  const canUpload = upload && Object.values(allowed).some(Boolean)
  const [tab, setTab] = useState(canUpload && !pathField ? 'upload' : 'workspace')
  useEffect(() => {
    if (query) setTab('workspace')
  }, [query])
  useEffect(() => {
    if (tab !== 'workspace' || pathField) return
    // The tab switches on pointer down and the popover can flip sides before click.
    const frame = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [tab, pathField])
  const [dragging, setDragging] = useState(false)
  const noun = imagesOnly ? 'images' : 'files'
  const filter = query?.trim().toLowerCase()
  const files = targets.filter(
    (t) => t.kind === 'file' && (!imagesOnly || t.contentType?.startsWith('image/')),
  )

  const matches = filter ? files.filter(file => file.path.toLowerCase().includes(filter)) : files

  async function chooseFiles(files: File[]) {
    if (!upload || !files.length || busy) return
    setBusy(true)
    try {
      await upload(multiple ? files : files.slice(0, 1))
    } finally {
      setBusy(false)
    }
  }

  return (
      <PopoverContent
        {...(id && { id })}
        data-property-picker={pathField ? '' : undefined}
        align="start"
        hideWhenDetached
        collisionPadding={8}
        aria-label={imagesOnly ? 'Insert image' : 'Insert file'}
        className="max-h-[min(85dvh,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-1rem)] p-1"
        onOpenAutoFocus={event => { if (pathField) event.preventDefault() }}
        onBlur={event => onLeave?.(event.relatedTarget)}
        onInteractOutside={event => {
          if (event.target === pathField?.current) event.preventDefault()
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={event => {
          if (busy || event.isComposing) event.preventDefault()
          else onEscape?.()
        }}
      >
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 gap-1">
          {canUpload && (
            <TabsList className="w-full shrink-0">
              <TabsTrigger disabled={busy} value="upload">
                Upload
              </TabsTrigger>
              <TabsTrigger
                disabled={busy}
                value="workspace"
                onClick={() => pathField?.current?.focus({ preventScroll: true })}
              >
                Workspace
              </TabsTrigger>
            </TabsList>
          )}
          {canUpload && (
            <TabsContent value="upload" className="min-h-0 overflow-y-auto">
              <input
                ref={input}
                type="file"
                multiple={multiple}
                hidden
                accept={acceptValueForCategories(allowed)}
                onChange={(event) => {
                  void chooseFiles(Array.from(event.target.files ?? []))
                  event.target.value = ''
                }}
              />
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => input.current?.click()}
                className="h-24 w-full gap-2 border-dashed border-border text-muted-foreground data-[dragging=true]:border-editor-caret data-[dragging=true]:bg-editor-selection"
                data-dragging={dragging}
                onDragOver={(event) => {
                  event.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setDragging(false)
                  void chooseFiles(Array.from(event.dataTransfer.files))
                }}
              >
                <CloudUpload data-icon="inline-start" aria-hidden="true" />
                <span aria-live="polite">{busy ? 'Uploading…' : 'Upload files'}</span>
              </Button>
            </TabsContent>
          )}
          <TabsContent value="workspace" className="flex min-h-0 min-w-0 flex-col">
            <Command ref={results} tabIndex={pathField ? -1 : undefined} shouldFilter={!pathField} label={`Search ${noun}`}
              className="h-auto min-h-0 gap-1 overflow-clip rounded-none! p-0 [&_[data-slot=command-input-wrapper]]:shrink-0 [&_[data-slot=command-input-wrapper]]:p-0">
              {!pathField && <CommandInput ref={search} placeholder={`Search ${noun}…`} />}
              <CommandList className="max-h-52 overscroll-contain">
                <CommandEmpty className="text-muted-foreground">
                  {files.length ? `No matching ${noun}` : `No ${noun} in this workspace`}
                </CommandEmpty>
                <CommandGroup className="p-0">
                  {matches.map((item) => {
                    const folder = parentPathFromPath(item.path)
                    return (
                      <CommandItem
                        key={item.id}
                        value={item.path}
                        title={item.path}
                        className="items-start gap-1.5 rounded-md px-1.5 py-1 text-subtle-foreground data-selected:text-foreground [&>svg:last-child]:hidden"
                        onSelect={() => select(item)}
                      >
                        {imagesOnly ? (
                          <img
                            src={item.url}
                            loading="lazy"
                            className="size-8 shrink-0 self-center rounded-sm bg-muted object-cover"
                            alt=""
                          />
                        ) : (
                          <span className="flex size-4 shrink-0 items-center justify-center">
                            <WorkspaceEntryIcon
                              className="mt-1"
                              kind={item.kind}
                              contentType={item.contentType}
                              name={item.label}
                            />
                          </span>
                        )}
                        <div className="min-w-0 self-center">
                          <div className="truncate">{item.label}</div>
                          {folder && <div className="truncate text-xs text-muted-foreground">{folder}</div>}
                        </div>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </TabsContent>
        </Tabs>
      </PopoverContent>
  )
}
