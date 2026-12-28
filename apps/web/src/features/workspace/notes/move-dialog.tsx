import { useMemo } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Field,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { FolderDestinationPicker } from '@/features/workspace/folder-destination-picker'
import type { EntryTarget, WorkspaceData } from '@/lib/workspace/types'
import { collectFolderIds } from '@/lib/workspace/utils'

type MoveDialogProps = {
  data: WorkspaceData
  moving: boolean
  onChangeDestination: (folderId: string | null) => void
  onClose: () => void
  onSubmit: () => void
  open: boolean
  target: EntryTarget | null
  value: string | null
}

export function MoveDialog({
  data,
  moving,
  onChangeDestination,
  onClose,
  onSubmit,
  open,
  target,
  value,
}: MoveDialogProps) {
  const disabledFolderIds = useMemo(() => collectDisabledFolderIds(target, data.folders), [data.folders, target])
  const selectedFolder = value
    ? data.folders.find((folder) => folder.id === value)
    : null
  const canUseDestination =
    value === null
      ? data.permissions.canCreateRootEntries
      : Boolean(selectedFolder?.permissions.canCreateChildren) && !disabledFolderIds.has(value)
  const canSubmit = !moving && target !== null && canUseDestination

  return (
    <Dialog onOpenChange={(nextOpen) => (!nextOpen ? onClose() : null)} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{moveDialogTitle(target)}</DialogTitle>
          <DialogDescription>Choose where this item should be moved.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field className="sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(12rem,16rem)] sm:items-center" orientation="horizontal">
            <FieldLabel>Move to</FieldLabel>
            <FolderDestinationPicker
              disabledFolderIds={disabledFolderIds}
              folders={data.folders}
              onValueChange={onChangeDestination}
              rootDisabled={!data.permissions.canCreateRootEntries}
              value={value}
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
          <Button disabled={!canSubmit} onClick={onSubmit} type="button">
            {moving ? 'Moving...' : 'Move'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function collectDisabledFolderIds(target: EntryTarget | null, folders: WorkspaceData['folders']) {
  const ids = new Set(folders.filter((folder) => !folder.permissions.canCreateChildren).map((folder) => folder.id))
  if (!target || target.type !== 'folder') {
    return ids
  }

  for (const folderId of collectFolderIds(folders, target.id)) {
    ids.add(folderId)
  }
  return ids
}

function moveDialogTitle(target: EntryTarget | null) {
  if (target?.type === 'folder') {
    return 'Move folder'
  }
  if (target?.type === 'file') {
    return 'Move file'
  }

  return 'Move note'
}
