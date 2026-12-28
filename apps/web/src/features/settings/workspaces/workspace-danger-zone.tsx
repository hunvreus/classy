import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'

import { LogOut, Trash2 } from '@/components/icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsRow } from '@/features/settings/settings-row'
import { getHttpErrorDisplay, HttpError } from '@/lib/http'
import { queryKeys } from '@/lib/query'
import { deleteWorkspace, leaveWorkspace, type WorkspaceSettings } from '@/lib/workspace/api'

type DangerProps = Pick<WorkspaceSettings, 'workspace' | 'role'> & {
  setError: (message: string | null) => void
}

type Action = 'leave' | 'delete'

export function WorkspaceDangerZone({ workspace, role, setError }: DangerProps) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [dialog, setDialog] = useState<Action | null>(null)
  const [handle, setHandle] = useState('')
  const action = useMutation({
    mutationFn: (kind: Action) => kind === 'leave' ? leaveWorkspace(workspace.id) : deleteWorkspace(workspace.id),
    onMutate: () => setError(null),
    onError(error, kind) {
      if (kind === 'leave') setError(error.message)
    },
    async onSuccess(_, kind) {
      if (kind === 'delete') client.removeQueries({ queryKey: queryKeys.workspaceSettings(workspace.id) })
      await client.invalidateQueries({ queryKey: queryKeys.workspaces() })
    },
  })
  const { isPending, error } = action
  const leaveReason = workspace.default ? 'You cannot leave your default workspace.'
    : role === 'owner' ? 'You cannot leave a workspace you own.' : null
  const deleteReason = workspace.default ? 'You cannot delete your default workspace.'
    : role !== 'owner' ? 'Only the workspace owner can delete it.' : null
  const deleteError = error instanceof HttpError && error.status === 409
    ? error.message
    : error && getHttpErrorDisplay(error).description
  const canDelete = !deleteReason && !isPending && handle.trim() === workspace.handle

  function close() {
    setDialog(null)
    setHandle('')
    action.reset()
  }

  function confirm(kind: Action) {
    if (isPending || (kind === 'leave' ? leaveReason : !canDelete)) return
    if (kind === 'leave') setDialog(null)
    action.mutate(kind, {
      onSuccess() {
        close()
        void navigate({ to: '/settings/workspaces' })
      },
    })
  }

  return (
    <>
      <WorkspaceDangerRows
        leaveReason={isPending ? 'Saving changes...' : leaveReason}
        deleteReason={isPending ? 'Saving changes...' : deleteReason}
        onDelete={() => setDialog('delete')}
        onLeave={() => setDialog('leave')}
      />
      <AlertDialog open={dialog === 'leave'} onOpenChange={open => { if (!open) setDialog(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave workspace?</AlertDialogTitle>
            <AlertDialogDescription>You will lose access to "{workspace.name}".</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={Boolean(leaveReason) || isPending} onClick={() => confirm('leave')} variant="destructive">
              Leave workspace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={dialog === 'delete'} onOpenChange={open => { if (!open && !isPending) close() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete workspace</DialogTitle>
            <DialogDescription>
              This permanently deletes "{workspace.name}" and all its data. Enter "{workspace.handle}" to confirm.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault()
            confirm('delete')
          }}>
            <Input
              aria-describedby={deleteError ? 'delete-workspace-error' : undefined}
              aria-label="Workspace handle"
              disabled={isPending}
              id="delete-workspace-handle"
              onChange={event => setHandle(event.target.value)}
              placeholder={workspace.handle}
              value={handle}
            />
            {deleteError && <p id="delete-workspace-error" className="text-sm text-destructive" role="alert">{deleteError}</p>}
            <DialogFooter>
              <DialogClose asChild>
                <Button disabled={isPending} type="button" variant="ghost">Cancel</Button>
              </DialogClose>
              <Button disabled={!canDelete} type="submit" variant="destructive">Delete workspace</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function WorkspaceDangerRows({ leaveReason, deleteReason, onLeave, onDelete }: {
  leaveReason: string | null
  deleteReason: string | null
  onLeave?: () => void
  onDelete?: () => void
}) {
  return (
    <section className="scroll-mt-6 space-y-4" id="danger">
      <h2 className="text-base font-semibold">Danger zone</h2>
      <div className="divide-y gap-0 rounded-lg border bg-card">
        <SettingsRow
          label={
            <>
              <Label>Leave workspace</Label>
              <p className="text-sm text-muted-foreground">Leave this workspace account.</p>
            </>
          }
        >
          <div className="flex justify-start md:justify-end">
            <DisabledTooltip content={leaveReason}>
              <Button disabled={!onLeave || !!leaveReason} onClick={onLeave} type="button" variant="outline">
                <LogOut data-icon="inline-start" />
                Leave
              </Button>
            </DisabledTooltip>
          </div>
        </SettingsRow>
        <SettingsRow
          label={
            <>
              <Label>Delete workspace</Label>
              <p className="text-sm text-muted-foreground">Permanently delete this workspace and all data.</p>
            </>
          }
        >
          <div className="flex justify-start md:justify-end">
            <DisabledTooltip content={deleteReason}>
              <Button disabled={!onDelete || !!deleteReason} onClick={onDelete} type="button" variant="destructive">
                <Trash2 data-icon="inline-start" />
                Delete
              </Button>
            </DisabledTooltip>
          </div>
        </SettingsRow>
      </div>
    </section>
  )
}

function DisabledTooltip({
  children,
  content,
}: {
  children: ReactNode
  content?: string | null
}) {
  if (!content) {
    return children
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{children}</span>
      </TooltipTrigger>
      <TooltipContent side="top">{content}</TooltipContent>
    </Tooltip>
  )
}
