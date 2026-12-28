import { uploadFeedback } from '@/lib/uploads/feedback'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ReadFeedback } from '@/components/read-feedback'
import type { Folder, WorkspaceMetadata } from '@/lib/workspace/types'
import { FolderDestinationPicker } from '../folder-destination-picker'
import { diskMessage, type Entry } from './files'
import type { LocalFiles } from './use-local-files'

export type LocalAccount = {
  user: string
  profile: { name: string; handle: string | null }
  origin: string
  items: { id: string; name: string; handle: string }[]
}
export type Destination = Pick<WorkspaceMetadata, 'workspace' | 'permissions'> & { folders: Folder[] }

export function CopyLocalFile({ local, entry, account, load, navigate }: {
  local: LocalFiles
  entry: Entry
  account: LocalAccount
  load: (workspace: string) => Promise<Destination>
  navigate: (path: string) => void
}) {
  const [workspace, setWorkspace] = useState(account.items[0].id)
  const [folder, setFolder] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const destination = useQuery({
    queryKey: ['copy-destination', account.origin, account.user, workspace],
    queryFn: async () => {
      const data = await load(workspace)
      return { ...data, folders: data.folders.filter(item => !item.deletedAt) }
    },
    gcTime: 0,
  })
  const target = destination.data
  const writable =
    target &&
    !destination.isError &&
    (folder
      ? target.folders.find((item) => item.id === folder)?.permissions.canCreateChildren
      : target.permissions.canCreateRootEntries)
  async function copy() {
    if (busy || !writable || !target) return
    setBusy(true)
    try {
      const version = local.active?.entry && local.active.entry.id === entry.id ? local.active.version : undefined
      const result = await local.disk.copy(entry.id, account.user, account.origin, workspace, folder, version)
      const created = result.created?.[0]
      if (!created) {
        toast.error(`Couldn’t copy “${entry.name}”`, { description: uploadFeedback(result).description })
        return
      }
      if (entry.id === entry.root) await local.remove(entry)
      local.setCopy(null)
      navigate('/' + target.workspace.handle + '/' + (created.kind === 'note' ? 'notes' : 'files') + '/' + created.id)
    } catch (error) {
      toast.error('Couldn’t copy this file', { description: diskMessage(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) local.setCopy(null)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy to workspace</DialogTitle>
          <DialogDescription className="break-words">
            Copy “{entry.name}” into Classy. The original stays on this computer.
            {entry.id === entry.root && ' Its shortcut will be removed from the sidebar.'}
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="copy-workspace">Workspace</FieldLabel>
          <Select
            value={workspace}
            disabled={busy}
            onValueChange={(value) => {
              setWorkspace(value)
              setFolder(null)
            }}
          >
            <SelectTrigger id="copy-workspace" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {account.items.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {destination.isPending || destination.error ? (
          <ReadFeedback query={destination} />
        ) : (
          target && (
            <Field inert={busy}>
              <FieldLabel>Folder</FieldLabel>
              <FolderDestinationPicker
                folders={target.folders}
                rootDisabled={!target.permissions.canCreateRootEntries}
                disabledFolderIds={
                  new Set(target.folders.filter((item) => !item.permissions.canCreateChildren).map((item) => item.id))
                }
                value={folder}
                onValueChange={setFolder}
              />
            </Field>
          )
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button disabled={busy || !writable} onClick={() => void copy()}>
            {busy ? 'Copying…' : 'Copy'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
