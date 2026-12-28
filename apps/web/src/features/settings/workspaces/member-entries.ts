import type { WorkspaceSettings } from '@/lib/workspace/api'
import type { Entry, MemberFilter } from '@/features/settings/workspaces/types'

export function workspaceMemberEntries(
  data: WorkspaceSettings | null,
  memberFilter: MemberFilter,
  memberQuery: string,
) {
  if (!data) {
    return []
  }

  const members: Array<Entry> = data.members.map((member) => ({
    email: member.email,
    handle: member.handle,
    id: member.id,
    image: member.image,
    kind: 'member',
    name: member.name,
    role: member.role,
    status: 'active',
  }))

  const invites: Array<Entry> = data.invites.map((invite) => ({
    email: invite.email,
    id: invite.id,
    image: null,
    kind: 'invite',
    name: invite.email,
    role: invite.role,
    status: 'pending',
  }))

  const normalizedQuery = memberQuery.trim().toLowerCase()

  return [...members, ...invites].filter((entry) => {
    if (memberFilter.startsWith('status:') && entry.status !== memberFilter.slice('status:'.length)) {
      return false
    }

    if (memberFilter.startsWith('role:') && entry.role !== memberFilter.slice('role:'.length)) {
      return false
    }

    if (!normalizedQuery) {
      return true
    }

    const handle = entry.kind === 'member' ? entry.handle : null
    return [entry.name, entry.email, handle]
      .filter(Boolean)
      .join('\n')
      .toLowerCase()
      .includes(normalizedQuery)
  })
}
