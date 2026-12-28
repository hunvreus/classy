import { getHttpErrorDisplay, HttpError, isAbortError } from '@/lib/http'
import { uploadFeedback } from '@/lib/uploads/feedback'
import { useRef, useState, type ComponentProps, type DragEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, CloudUpload } from '@/components/icons'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { FolderDestinationPicker } from '@/features/workspace/folder-destination-picker'
import { MarkdownLogo, NotionLogo, ObsidianLogo } from '@/features/workspace/imports/import-icons'
import { createWorkspaceImport, type ImportSource } from '@/lib/imports/api'
import { importDestinationLabel, waitForImportCompletion } from '@/features/workspace/imports/progress'
import { queryKeys } from '@/lib/query'
import { cn } from '@/lib/utils'
import type { Folder } from '@/lib/workspace/types'

type WorkspaceImportMenuProps = {
  align?: 'start' | 'center' | 'end'
  buttonLabel?: string
  buttonVariant?: ComponentProps<typeof Button>['variant']
  disabled?: boolean
  folders?: Array<Folder>
  workspaceId: string
}

export function WorkspaceImportMenu({
  align = 'end',
  buttonLabel = 'Import',
  buttonVariant,
  disabled = false,
  folders = [],
  workspaceId,
}: WorkspaceImportMenuProps) {
  const [source, setSource] = useState<ImportSource>('markdown')
  const [open, setOpen] = useState(false)

  function openImport(nextSource: ImportSource) {
    setSource(nextSource)
    setOpen(true)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button disabled={disabled} type="button" variant={buttonVariant}>
            {buttonLabel}
            <ChevronDown data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-56">
          <DropdownMenuItem onSelect={() => openImport('markdown')}>
            <MarkdownLogo className="size-4" />
            Import Markdown files
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openImport('obsidian')}>
            <ObsidianLogo className="size-4" />
            Import from Obsidian
          </DropdownMenuItem>
          <DropdownMenuItem disabled>
            <NotionLogo className="size-4" />
            Import from Notion
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open ? (
        <WorkspaceImportDialog
          initialSource={source}
          folders={folders}
          onOpenChange={setOpen}
          open={open}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}

type WorkspaceImportDialogProps = {
  folders?: Array<Folder>
  initialSource: ImportSource
  initialDestinationFolderId?: string | null
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}

export function WorkspaceImportDialog({
  folders = [],
  initialDestinationFolderId = null,
  initialSource,
  onOpenChange,
  open,
  workspaceId,
}: WorkspaceImportDialogProps) {
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [destinationFolderId, setDestinationFolderId] = useState<string | null>(initialDestinationFolderId)
  const [includeAttachments, setIncludeAttachments] = useState(true)
  const [rewriteLinks, setRewriteLinks] = useState(true)
  const source = initialSource
  const dialogTitle = source === 'obsidian' ? 'Import from Obsidian' : 'Import Markdown files'

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!file) {
        throw new Error(`Choose a ${source === 'obsidian' ? 'vault' : 'Markdown'} zip first.`)
      }
      return createWorkspaceImport(workspaceId, {
        destinationFolderId,
        files: [file],
        includeAttachments,
        rewriteLinks,
        source,
      })
    },
    onSuccess: async () => {
      closeDialog()
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceImports(workspaceId) })
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
    },
  })

  function startImport() {
    if (!file) {
      return
    }

    const fileName = file.name
    const destination = importDestinationLabel(folders, destinationFolderId)

    const id = toast.loading(`Importing ${sourceLabel(source)} from "${fileName}" into ${destination}...`)
    void startAndWaitForImport().then((row) => {
      const { type, title, description } = uploadFeedback(row, 'Imported')
      toast[type](title, { id, description })
    }, (error) => {
      if (isAbortError(error)) {
        toast.dismiss(id)
        return
      }
      if (error instanceof HttpError) {
        const { title, description, requestId } = getHttpErrorDisplay(error)
        toast.error(title, { id, description: requestId ? `${description} Request ID: ${requestId}` : description })
        return
      }
      toast.error('Could not confirm import', { id, description: 'Check import history before trying again.' })
    }).finally(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceImports(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceEntries(workspaceId) })
    })
  }

  async function startAndWaitForImport() {
    const row = await createMutation.mutateAsync()
    return waitForImportCompletion(workspaceId, row.id)
  }

  function closeDialog() {
    setFile(null)
    setDragging(false)
    setDestinationFolderId(initialDestinationFolderId)
    setIncludeAttachments(true)
    setRewriteLinks(true)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
    onOpenChange(false)
  }

  function chooseFile(nextFile: File | null) {
    setFile(nextFile)
    if (!nextFile && fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  function dropFile(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    setDragging(false)
    chooseFile(event.dataTransfer.files.item(0))
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          onOpenChange(true)
          return
        }
        closeDialog()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>
            Import a zip file into this workspace.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <input
            accept=".zip,application/zip"
            className="sr-only"
            id={`workspace-import-file-${workspaceId}`}
            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
            ref={fileInputRef}
            type="file"
          />
          <button
            className={cn(
              'flex min-h-32 w-full items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-sm transition-colors hover:border-ring/60 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
              dragging && 'border-ring bg-muted/50 ring-3 ring-ring/30',
            )}
            onClick={() => fileInputRef.current?.click()}
            onDragEnter={() => setDragging(true)}
            onDragLeave={() => setDragging(false)}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDrop={dropFile}
            type="button"
          >
            <span className="flex max-w-sm flex-col items-center gap-2">
              <CloudUpload className="size-5 text-muted-foreground" />
              <span className="text-muted-foreground">
                {file ? file.name : (
                  <>
                    Drag and drop your zip file or <span className="text-foreground underline underline-offset-4">choose a file</span>
                  </>
                )}
              </span>
            </span>
          </button>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor={`workspace-import-attachments-${workspaceId}`}>Include attachments</FieldLabel>
                <FieldDescription>
                  Import supported files referenced by the selected archive.
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={includeAttachments}
                className="shrink-0"
                id={`workspace-import-attachments-${workspaceId}`}
                onCheckedChange={setIncludeAttachments}
              />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor={`workspace-import-links-${workspaceId}`}>Rewrite links</FieldLabel>
                <FieldDescription>
                  Update imported Markdown links to point at the created notes and files.
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={rewriteLinks}
                className="shrink-0"
                id={`workspace-import-links-${workspaceId}`}
                onCheckedChange={setRewriteLinks}
              />
            </Field>
            <Field className="sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(12rem,16rem)] sm:items-center" orientation="horizontal">
              <FieldLabel>Import into</FieldLabel>
              <FolderDestinationPicker
                folders={folders}
                onValueChange={setDestinationFolderId}
                value={destinationFolderId}
              />
            </Field>
          </FieldGroup>
        </div>

        <DialogFooter>
          <Button onClick={closeDialog} type="button" variant="ghost">
            Cancel
          </Button>
          <Button disabled={!file || createMutation.isPending} onClick={startImport} type="button">
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function sourceLabel(source: ImportSource) {
  return source === 'obsidian' ? 'Obsidian' : 'Markdown'
}
