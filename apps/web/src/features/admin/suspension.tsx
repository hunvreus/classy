import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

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
import { Textarea } from '@/components/ui/textarea'
import { setAdminUserSuspended, setAdminWorkspaceSuspended } from '@/lib/admin/api'

type Suspension = {
  id: string
  suspended: boolean
  reason: string | null
} & (
  | { kind: 'user'; suspendDefaultWorkspace: boolean }
  | { kind: 'workspace' }
)

export function useSuspension() {
  const client = useQueryClient()
  return useMutation({
    mutationFn(change: Suspension) {
      const { id, reason, suspended } = change
      return change.kind === 'user'
        ? setAdminUserSuspended(id, { reason, suspended, suspendDefaultWorkspace: change.suspendDefaultWorkspace })
        : setAdminWorkspaceSuspended(id, { reason, suspended })
    },
    onSuccess(_, { kind, suspended }) {
      const subject = kind === 'user' ? 'User' : 'Workspace'
      toast.success(`${subject} ${suspended ? 'suspended' : 'unsuspended'}.`)
      if (kind === 'user') void client.invalidateQueries({ queryKey: ['adminUsers'] })
      void client.invalidateQueries({ queryKey: ['adminWorkspaces'] })
      void client.invalidateQueries({ queryKey: ['auditEvents'] })
    },
    onError(error, { kind }) {
      toast.error(error instanceof Error ? error.message : `Unable to update ${kind}.`)
    },
  })
}

type ActionProps = {
  disabled: boolean
  id: string
  name: string
  suspended: boolean
  suspension: Pick<ReturnType<typeof useSuspension>, 'isPending' | 'mutate'>
} & (
  | { kind: 'user'; hasDefaultWorkspace: boolean }
  | { kind: 'workspace' }
)

export function SuspensionAction(props: ActionProps) {
  const { id, kind, name, suspended, suspension } = props
  const disabled = props.disabled || suspension.isPending
  const showDefaultWorkspaceOption = kind === 'user' && props.hasDefaultWorkspace && !suspended
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [suspendDefaultWorkspace, setSuspendDefaultWorkspace] = useState(false)
  const action = suspended ? 'unsuspend' : 'suspend'
  const label = suspended ? 'Unsuspend' : 'Suspend'
  const title = `${label} ${kind}?`
  function confirm() {
    if (disabled) return
    const change = { id, suspended: !suspended, reason: suspended ? null : reason.trim() || null }
    suspension.mutate(kind === 'user'
      ? { ...change, kind, suspendDefaultWorkspace: showDefaultWorkspaceOption && suspendDefaultWorkspace }
      : { ...change, kind })
  }

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (!nextOpen) {
      setReason('')
      setSuspendDefaultWorkspace(false)
    }
  }

  return (
    <div className="ml-auto flex justify-end">
      <Button
        disabled={disabled}
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant={suspended ? 'outline' : 'destructive'}
      >
        {label}
      </Button>
      <AlertDialog onOpenChange={handleOpenChange} open={open}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>
              {suspensionDescription(kind, suspended, name)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor={`admin-${kind}-${action}-reason`}>
              Reason
              <span className="font-normal text-muted-foreground"> optional</span>
            </label>
            <Textarea
              id={`admin-${kind}-${action}-reason`}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Add a short audit note..."
              value={reason}
            />
          </div>
          {showDefaultWorkspaceOption ? (
            <label className="flex items-start gap-2 text-sm" htmlFor={`admin-${kind}-${action}-default-workspace`}>
              <input
                checked={suspendDefaultWorkspace}
                className="mt-0.5 size-4 rounded border border-input accent-primary"
                id={`admin-${kind}-${action}-default-workspace`}
                onChange={(event) => setSuspendDefaultWorkspace(event.target.checked)}
                type="checkbox"
              />
              <span className="leading-5">
                Also suspend this user&apos;s default workspace.
              </span>
            </label>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={disabled}
              onClick={confirm}
              variant={suspended ? 'default' : 'destructive'}
            >
              {label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function suspensionDescription(kind: 'user' | 'workspace', suspended: boolean, name: string) {
  if (kind === 'user') {
    return suspended
      ? `${name} will be able to sign in again. Suspended workspaces must be restored separately.`
      : `This will block ${name} from signing in and revoke their active sessions.`
  }

  return suspended
    ? `This will restore access to ${name}. Members will be able to use the workspace again.`
    : `This will block members from accessing ${name}. Existing workspace content is not deleted.`
}
