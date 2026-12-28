import { useState } from 'react'

import { Trash2 } from '@/components/icons'
import { ReadFeedback } from '@/components/read-feedback'
import { SearchInput } from '@/components/search-field'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { WorkspaceSettings } from '@/lib/workspace/api'
import { getUserFallback, roleLabel } from '@/lib/workspace/display'
import { InviteMemberDialog, MemberConfirmation, type MemberChange } from './member-dialogs'
import { MemberRow, MembersTable } from './members-table'
import type { MemberFilter } from './types'
import { useWorkspaceMembers } from './use-workspace-members'

type WorkspaceMembersSectionProps = {
  data: WorkspaceSettings
  sessionUserId: string
  setError: (message: string | null) => void
}

export function WorkspaceMembersSection({ data, sessionUserId, setError }: WorkspaceMembersSectionProps) {
  const members = useWorkspaceMembers(data, setError)
  const { entries, memberFilter, memberQuery, searchDisabled, saving } = members
  const [change, setChange] = useState<MemberChange | null>(null)

  return (
    <section className="@container scroll-mt-6 space-y-4" id="members">
      <h2 className="text-base font-semibold">Members</h2>
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          className="w-full @lg:w-56"
          disabled={searchDisabled}
          onChange={(event) => members.setMemberQuery(event.target.value)}
          placeholder="Search members..."
          value={memberQuery}
        />
        <Select onValueChange={(value) => members.setMemberFilter(value as MemberFilter)} value={memberFilter}>
          <SelectTrigger>
            <SelectValue placeholder="Filter" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">All</SelectItem>
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Status</SelectLabel>
              <SelectItem value="status:active">Active</SelectItem>
              <SelectItem value="status:pending">Pending</SelectItem>
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>Role</SelectLabel>
              <SelectItem value="role:owner">Owner</SelectItem>
              <SelectItem value="role:admin">Admin</SelectItem>
              <SelectItem value="role:member">Member</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <InviteMemberDialog members={members} />
      </div>
      {change && <MemberConfirmation change={change} close={() => setChange(null)} members={members} />}

      <MembersTable>
        {entries.length === 0 && (
          <ReadFeedback
            colSpan={5}
            emptyTitle={searchDisabled ? 'No members or pending invites' : 'No matching members or invites'}
          />
        )}
        {entries.map((entry) => {
          const disabled = saving || (entry.kind === 'member' &&
            (entry.role === 'owner' || (entry.id === sessionUserId && data.workspace.default)))
          const name = entry.name.trim()
          const primaryLabel = name || entry.email
          const showEmail = entry.email !== primaryLabel
          const handle = entry.kind === 'member' ? entry.handle?.trim() || null : null

          return (
            <MemberRow
              key={`${entry.kind}:${entry.id}`}
              avatar={
                <Avatar seed={entry.kind === 'invite' ? entry.email : entry.id} tone="muted">
                  <AvatarImage alt={primaryLabel} src={entry.image ?? undefined} />
                  <AvatarFallback>
                    {getUserFallback({
                      email: entry.email,
                      handle,
                      name,
                    })}
                  </AvatarFallback>
                </Avatar>
              }
              identity={
                <>
                  <h3 className="text-sm font-medium">{primaryLabel}</h3>
                  {showEmail && <p className="text-sm text-muted-foreground">{entry.email}</p>}
                </>
              }
              handle={handle}
              status={
                <Badge variant="secondary" className={entry.status === 'active' ? undefined : 'text-muted-foreground'}>
                  {entry.status === 'active' ? 'Active' : 'Pending'}
                </Badge>
              }
              role={
                <Select
                  disabled={disabled}
                  onValueChange={nextRole => {
                    if (nextRole === 'admin' || nextRole === 'member') setChange({ kind: 'role', entry, nextRole })
                  }}
                  value={entry.role}
                >
                  <SelectTrigger aria-label={`Role for ${primaryLabel}`} className="w-full" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem disabled value="owner">
                        {roleLabel('owner')}
                      </SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="member">Member</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              }
              actions={
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button
                        aria-label="Remove"
                        disabled={disabled}
                        onClick={() => setChange({ kind: 'remove', entry })}
                        size="icon-sm"
                        type="button"
                        variant="destructive"
                      >
                        <Trash2 />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">Remove</TooltipContent>
                </Tooltip>
              }
            />
          )
        })}
      </MembersTable>
    </section>
  )
}
