import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { Blocks, Home, Logs, Users } from '@/components/icons'
import { SearchInput } from '@/components/search-field'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { TableCell, TableRow } from '@/components/ui/table'
import { listAdminAuditEvents, listAdminUsers, listAdminWorkspaces, type AdminAuditEvent, type AdminUser, type AdminWorkspace } from '@/lib/admin/api'
import { cn } from '@/lib/utils'
import { getUserFallback } from '@/lib/workspace/display'
import { AdminTable, type AdminTab } from './admin-table'
import { SuspensionAction, useSuspension } from './suspension'

const navButton = 'text-subtle-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground'
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const adminSections: Array<{ icon: typeof Users; label: string; value: AdminTab }> = [
  { icon: Users, label: 'Users', value: 'users' },
  { icon: Blocks, label: 'Workspaces', value: 'workspaces' },
  { icon: Logs, label: 'Logs', value: 'logs' },
]

export function AdminPage({ currentUserId }: { currentUserId: string }) {
  const [tab, setTab] = useState<AdminTab>('users')
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedAdminQuery(query)
  const activeSection = adminSections.find((section) => section.value === tab) ?? adminSections[0]

  return (
    <div className="flex min-h-svh min-w-0 flex-col">
      <header className="sticky top-0 z-10 flex h-11 items-center gap-1 border-b bg-background px-3">
        <Button
          asChild
          aria-label="Home"
          className={navButton}
          size="icon-sm"
          variant="ghost"
        >
          <Link to="/">
            <Home />
          </Link>
        </Button>
        <Separator className="mx-1 h-5" orientation="vertical" />
        {adminSections.map((section) => {
          const Icon = section.icon
          return (
            <Button
              aria-pressed={tab === section.value}
              className={cn(
                navButton,
                tab === section.value && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
              )}
              key={section.value}
              onClick={() => setTab(section.value)}
              type="button"
              variant="ghost"
            >
              <Icon data-icon="inline-start" />
              {section.label}
            </Button>
          )
        })}
      </header>
      <main className="w-full min-w-0 flex-1 px-6 py-8">
        <div className="min-w-0 space-y-8">
          <h1 className="text-2xl font-semibold">{activeSection.label}</h1>
          <section className="space-y-3">
            <SearchInput
              className="w-56"
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${tab}`}
              value={query}
            />

            {tab === 'users' ? (
              <AdminUsersTable currentUserId={currentUserId} query={debouncedQuery} />
            ) : tab === 'workspaces' ? (
              <AdminWorkspacesTable query={debouncedQuery} />
            ) : (
              <AdminAuditEventsTable query={debouncedQuery} />
            )}
          </section>
        </div>
      </main>
    </div>
  )
}

function useDebouncedAdminQuery(query: string) {
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const trimmedQuery = query.trim()

  useEffect(() => {
    if (!trimmedQuery) {
      setDebouncedQuery('')
      return
    }

    const timeout = window.setTimeout(() => {
      setDebouncedQuery(trimmedQuery)
    }, 200)

    return () => window.clearTimeout(timeout)
  }, [trimmedQuery])

  return debouncedQuery
}

function AdminUsersTable({ currentUserId, query }: { currentUserId: string; query: string }) {
  const result = useQuery({ queryKey: ['adminUsers', query], queryFn: () => listAdminUsers(query) })
  const suspension = useSuspension()
  return (
    <AdminTable kind="users" query={result} filtered={Boolean(query)}>
      {(result.data?.users ?? []).map(user => (
        <AdminUserRow key={user.id} user={user} currentUserId={currentUserId} suspension={suspension} />
      ))}
    </AdminTable>
  )
}

function AdminUserRow({ currentUserId, user, suspension }: {
  currentUserId: string
  user: AdminUser
  suspension: ReturnType<typeof useSuspension>
}) {
  const suspended = Boolean(user.suspendedAt)

  return (
    <TableRow className="h-14">
      <TableCell className="pl-4">
        <div className="flex max-w-80 min-w-0 items-center gap-2">
          <Avatar seed={user.id} size="sm">
            <AvatarImage alt={user.name} src={user.image ?? undefined} />
            <AvatarFallback>
              {getUserFallback({ email: user.email, name: user.name })}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate font-medium">{user.name}</div>
            <div className="truncate text-xs text-muted-foreground">{user.handle ? `@${user.handle}` : 'No handle'}</div>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <div className="max-w-72 truncate">{user.email}</div>
      </TableCell>
      <TableCell>
        <StatusBadge suspended={suspended} />
      </TableCell>
      <TableCell>{user.teamCount}</TableCell>
      <TableCell>{date.format(new Date(user.createdAt))}</TableCell>
      <TableCell className="pr-4">
        <SuspensionAction
          kind="user"
          id={user.id}
          name={user.email}
          disabled={user.id === currentUserId || user.isSuperadmin}
          hasDefaultWorkspace={Boolean(user.defaultWorkspaceId)}
          suspended={suspended}
          suspension={suspension}
        />
      </TableCell>
    </TableRow>
  )
}

function AdminWorkspacesTable({ query }: { query: string }) {
  const result = useQuery({ queryKey: ['adminWorkspaces', query], queryFn: () => listAdminWorkspaces(query) })
  const suspension = useSuspension()
  return (
    <AdminTable kind="workspaces" query={result} filtered={Boolean(query)}>
      {(result.data?.workspaces ?? []).map(workspace => (
        <AdminWorkspaceRow key={workspace.id} workspace={workspace} suspension={suspension} />
      ))}
    </AdminTable>
  )
}

function AdminWorkspaceRow({ workspace, suspension }: {
  workspace: AdminWorkspace
  suspension: ReturnType<typeof useSuspension>
}) {
  const suspended = Boolean(workspace.suspendedAt)

  return (
    <TableRow className="h-14">
      <TableCell className="pl-4">
        <div className="max-w-80">
          <div className="truncate font-medium">{workspace.name}</div>
          <div className="truncate text-xs text-muted-foreground">/{workspace.handle}</div>
        </div>
      </TableCell>
      <TableCell>
        <StatusBadge suspended={suspended} />
      </TableCell>
      <TableCell>
        <div className="flex max-w-56 min-w-0 items-center gap-2">
          <Avatar seed={workspace.ownerEmail ?? workspace.id} size="sm">
            <AvatarImage alt={workspace.ownerName ?? workspace.ownerEmail ?? 'Owner'} src={workspace.ownerImage ?? undefined} />
            <AvatarFallback>
              {getUserFallback({ email: workspace.ownerEmail, name: workspace.ownerName })}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate">{workspace.ownerName ?? 'Unknown'}</div>
            <div className="truncate text-xs text-muted-foreground">{workspace.ownerEmail ?? workspace.id}</div>
          </div>
        </div>
      </TableCell>
      <TableCell>{workspace.memberCount}</TableCell>
      <TableCell>{workspace.fileCount}</TableCell>
      <TableCell>{workspace.noteCount}</TableCell>
      <TableCell>{date.format(new Date(workspace.createdAt))}</TableCell>
      <TableCell className="pr-4">
        <SuspensionAction
          kind="workspace"
          id={workspace.id}
          name={workspace.name}
          disabled={workspace.isProtectedSuperadminDefault}
          suspended={suspended}
          suspension={suspension}
        />
      </TableCell>
    </TableRow>
  )
}

function StatusBadge({ suspended }: { suspended: boolean }) {
  return suspended ? (
    <Badge variant="destructive">Suspended</Badge>
  ) : (
    <Badge variant="outline">Active</Badge>
  )
}

function AdminAuditEventsTable({ query }: { query: string }) {
  const result = useQuery({ queryKey: ['auditEvents', query], queryFn: () => listAdminAuditEvents(query) })
  return (
    <AdminTable kind="logs" query={result} filtered={Boolean(query)}>
      {(result.data?.events ?? []).map(event => <AdminAuditEventRow event={event} key={event.id} />)}
    </AdminTable>
  )
}

function AdminAuditEventRow({ event }: { event: AdminAuditEvent }) {
  return (
    <TableRow className="h-14">
      <TableCell className="pl-4">
        <Badge variant="outline">{event.action}</Badge>
      </TableCell>
      <TableCell>
        <div className="max-w-64">
          <div className="truncate font-medium">{event.actorEmail ?? event.actorKind}</div>
          <div className="truncate text-xs text-muted-foreground">{event.actorUserId ?? event.actorAgentId ?? event.actorKind}</div>
        </div>
      </TableCell>
      <TableCell>
        <Badge variant="outline">{event.source}</Badge>
      </TableCell>
      <TableCell>
        <div className="max-w-48">
          <div className="truncate capitalize">{event.scopeType}</div>
          {event.scopeId ? <div className="truncate text-xs text-muted-foreground">{event.scopeId}</div> : null}
        </div>
      </TableCell>
      <TableCell>
        <div className="max-w-64">
          <div className="truncate capitalize">{event.targetDisplay ?? event.targetType ?? 'None'}</div>
          {event.targetId ? <div className="truncate text-xs text-muted-foreground">{event.targetId}</div> : null}
        </div>
      </TableCell>
      <TableCell>
        <div className="max-w-80 truncate text-sm text-muted-foreground">
          {event.reason ?? 'None'}
        </div>
      </TableCell>
      <TableCell className="pr-4">{dateTime.format(new Date(event.createdAt))}</TableCell>
    </TableRow>
  )
}
