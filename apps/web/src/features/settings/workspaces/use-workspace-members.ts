import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'

import type { Entry, MemberFilter } from '@/features/settings/workspaces/types'
import { workspaceMemberEntries } from '@/features/settings/workspaces/member-entries'
import { inviteRecipients, sendInvites } from '@/lib/invites/batch'
import { queryKeys } from '@/lib/query'
import {
  inviteWorkspaceMember,
  removeWorkspaceMember,
  revokeWorkspaceInvite,
  updateWorkspaceInviteRole,
  updateWorkspaceMemberRole,
  type WorkspaceInviteRole,
  type WorkspaceRole,
  type WorkspaceSettings,
} from '@/lib/workspace/api'

type Edit =
  | { entry: Entry; action: 'remove'; revokeDelegated: boolean }
  | { entry: Entry; action: 'role'; role: WorkspaceInviteRole }

function applyEdit(data: WorkspaceSettings, edit: Edit): WorkspaceSettings {
  const { entry } = edit
  function update<T extends { id: string; role: WorkspaceRole }>(rows: T[]) {
    return edit.action === 'remove'
      ? rows.filter(row => row.id !== entry.id)
      : rows.map(row => row.id === entry.id ? { ...row, role: edit.role } : row)
  }
  return entry.kind === 'invite'
    ? { ...data, invites: update(data.invites) }
    : { ...data, members: update(data.members) }
}

async function submitEdit(workspaceId: string, edit: Edit) {
  const { entry } = edit
  if (edit.action === 'remove') {
    return entry.kind === 'invite'
      ? revokeWorkspaceInvite(workspaceId, entry.id)
      : removeWorkspaceMember(workspaceId, entry.id, edit.revokeDelegated)
  }
  return entry.kind === 'invite'
    ? updateWorkspaceInviteRole(workspaceId, entry.id, edit.role)
    : updateWorkspaceMemberRole(workspaceId, entry.id, edit.role)
}

export function useWorkspaceMembers(data: WorkspaceSettings, setError: (message: string | null) => void) {
  const workspaceId = data.workspace.id
  const [memberFilter, setMemberFilter] = useState<MemberFilter>('all')
  const [memberQuery, setMemberQuery] = useState('')
  const [inviteOpen, changeInviteOpen] = useState(false)
  const [inviteEmails, changeInviteEmails] = useState('')
  const [inviteEmailsError, setInviteEmailsError] = useState<string | null>(null)
  const [inviteRole, setInviteRole] = useState<WorkspaceInviteRole>('member')
  const queryClient = useQueryClient()

  const queryKey = queryKeys.workspaceSettings(workspaceId)
  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const edit = useMutation({
    mutationFn: (edit: Edit) => submitEdit(workspaceId, edit),
    onMutate: () => setError(null),
    onError: error => setError(error.message),
    onSuccess: (_, change) => {
      queryClient.setQueryData<WorkspaceSettings>(queryKey, current => current && applyEdit(current, change))
    },
    onSettled: refresh,
  })

  // Only the membership list is optimistic. Other settings and background
  // refreshes must survive a rejected change.
  const visible = useMemo(() => edit.isPending ? applyEdit(data, edit.variables) : data,
    [data, edit.isPending, edit.variables])
  const entries = useMemo(() => workspaceMemberEntries(visible, memberFilter, memberQuery),
    [visible, memberFilter, memberQuery])

  const invite = useMutation({
    mutationFn: (emails: string[]) => sendInvites(
      emails, [...visible.members, ...visible.invites],
      email => inviteWorkspaceMember(workspaceId, { email, role: inviteRole }),
    ),
    onMutate: () => {
      setError(null)
      setInviteEmailsError(null)
    },
    onSuccess: ({ ignored, invitedCount, failure }) => {
      if (failure) {
        changeInviteEmails(failure.remaining)
        setInviteEmailsError(failure.message)
      } else {
        changeInviteEmails('')
        setInviteRole('member')
        changeInviteOpen(false)
      }
      if (invitedCount) toast.success(invitedCount === 1 ? 'Invite sent.' : `Invites sent (${invitedCount}).`)
      if (ignored.length) {
        toast.warning(ignored.length === 1
          ? `${ignored[0]} is already a member or has a pending invite.`
          : `${ignored.length} addresses already have access or pending invites.`)
      }
    },
    onSettled: refresh,
  })

  function inviteMember() {
    const recipients = inviteRecipients(inviteEmails)
    if (!recipients.emails) return setInviteEmailsError(recipients.error)
    invite.mutate(recipients.emails)
  }

  function removeEntry(entry: Entry, revokeDelegated = false) {
    edit.mutate({ action: 'remove', entry, revokeDelegated })
  }

  function changeRole(entry: Entry, role: WorkspaceRole) {
    if (role !== 'owner' && entry.role !== role) edit.mutate({ action: 'role', entry, role })
  }

  return {
    entries,
    searchDisabled: visible.members.length + visible.invites.length === 0,
    inviteEmails,
    inviteEmailsError,
    inviteOpen,
    inviteRole,
    memberFilter,
    memberQuery,
    saving: invite.isPending || edit.isPending,
    changeRole,
    inviteMember,
    removeEntry,
    setInviteEmails(value: string) {
      changeInviteEmails(value)
      setInviteEmailsError(null)
    },
    setInviteOpen(open: boolean) {
      changeInviteOpen(open)
      if (!open) setInviteEmailsError(null)
    },
    setInviteRole,
    setMemberFilter,
    setMemberQuery,
  }
}
