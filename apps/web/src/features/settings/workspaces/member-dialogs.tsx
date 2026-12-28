import { useState } from 'react'
import { Loader2, Plus } from '@/components/icons'

import { Checkbox } from '@/components/ui/checkbox'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { parseInviteEmails } from '@/lib/invites/email'
import type { WorkspaceInviteRole } from '@/lib/workspace/api'
import { roleLabel } from '@/lib/workspace/display'
import type { Entry } from './types'
import type { useWorkspaceMembers } from './use-workspace-members'

type Members = ReturnType<typeof useWorkspaceMembers>
export type MemberChange =
  | { kind: 'remove'; entry: Entry }
  | { kind: 'role'; entry: Entry; nextRole: WorkspaceInviteRole }

export function MemberConfirmation({ change, close, members }: {
  change: MemberChange
  close: () => void
  members: Pick<Members, 'removeEntry' | 'changeRole' | 'saving'>
}) {
  const [revokeDelegated, setRevokeDelegated] = useState(false)
  const { entry } = change
  const isInvite = entry.kind === 'invite'
  const title = change.kind === 'role' ? 'Change role?' : isInvite ? 'Remove invite?' : 'Remove member?'
  const message = change.kind === 'role'
    ? `Change role from ${roleLabel(entry.role)} to ${roleLabel(change.nextRole)}?`
    : isInvite
      ? `This revokes the pending invite for ${entry.email}.`
      : `This removes ${entry.name} from the workspace. Items shared with them directly remain accessible.`

  function confirm() {
    if (change.kind === 'role') members.changeRole(entry, change.nextRole)
    else members.removeEntry(entry, !isInvite && revokeDelegated)
  }

  return (
    <AlertDialog open onOpenChange={open => { if (!open) close() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{message}</AlertDialogDescription>
        </AlertDialogHeader>
        {change.kind === 'remove' && !isInvite && (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={revokeDelegated} onCheckedChange={value => setRevokeDelegated(value === true)} />
            Also revoke shares, public links and pending invitations this member created in this workspace.
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel variant="ghost">Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={members.saving}
            onClick={confirm}
            variant={change.kind === 'remove' ? 'destructive' : 'default'}
          >
            {change.kind === 'remove' ? 'Remove' : 'Change role'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function InviteMemberDialog({ members }: { members: Members }) {
  const { inviteOpen, inviteEmails, inviteEmailsError, inviteRole, saving } = members
  const disabled = saving || parseInviteEmails(inviteEmails).length === 0
  return (
    <Dialog open={inviteOpen} onOpenChange={members.setInviteOpen}>
      <DialogTrigger asChild>
        <Button className="ml-auto" type="button">
          <Plus data-icon="inline-start" />
          Invite member
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite member</DialogTitle>
          <DialogDescription>Invite one or more people by entering comma-separated emails.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!disabled) members.inviteMember()
          }}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="invite-emails">Email(s)</Label>
              <Input
                disabled={saving}
                id="invite-emails"
                aria-invalid={!!inviteEmailsError}
                aria-describedby={inviteEmailsError ? 'invite-emails-error' : undefined}
                onChange={(event) => members.setInviteEmails(event.target.value)}
                placeholder="john@example.com, claire@example.com"
                value={inviteEmails}
              />
              {inviteEmailsError ? <p id="invite-emails-error" role="alert" className="text-sm text-destructive">{inviteEmailsError}</p> : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="invite-role">Role</Label>
              <Select
                disabled={saving}
                onValueChange={(value) => members.setInviteRole(value as WorkspaceInviteRole)}
                value={inviteRole}
              >
                <SelectTrigger id="invite-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="member">Member</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={disabled} type="submit">
              Send invite
              {saving ? <Loader2 data-icon="inline-end" className="ml-2 animate-spin" /> : null}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
