import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'
import type { DownloadFormat, DownloadInput, DownloadTarget } from '@/features/workspace/state/use-workspace-downloads'

type DownloadDialogProps = {
  onOpenChange: (open: boolean) => void
  onSubmit: (input: DownloadInput) => void
  open: boolean
  target: DownloadTarget | null
}

export function DownloadDialog({ onOpenChange, onSubmit, open, target }: DownloadDialogProps) {
  const [format, setFormat] = useState<DownloadFormat>('markdown')
  const [includeFiles, setIncludeFiles] = useState(true)
  const description = target ? exportDescription(target) : ''

  useEffect(() => {
    if (!target) {
      return
    }
    setFormat('markdown')
    setIncludeFiles(true)
  }, [target])

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export</DialogTitle>
          <DialogDescription>
            {description}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <Label className="text-sm font-medium" htmlFor="download-format">
              Format
            </Label>
            <NativeSelect
              className="shrink-0"
              id="download-format"
              onChange={(event) => setFormat(event.target.value === 'html' ? 'html' : 'markdown')}
              value={format}
            >
              <option value="markdown">Markdown</option>
              <option value="html">HTML</option>
            </NativeSelect>
          </div>

          {target ? (
            <div className="flex items-center justify-between gap-4">
              <Label className="text-sm font-medium" htmlFor="download-include-files">
                Include attached files
              </Label>
              <Switch
                checked={includeFiles}
                className="shrink-0"
                id="download-include-files"
                onCheckedChange={setIncludeFiles}
              />
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!target}
            onClick={() => {
              if (target) {
                onSubmit({ format, includeFiles, target })
              }
            }}
          >
            Export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function exportDescription(target: DownloadTarget) {
  const kind = target.type === 'workspace' ? 'workspace' : target.type
  return `This will export the "${target.label}" ${kind} as an archive. You'll be notified when it's ready.`
}
