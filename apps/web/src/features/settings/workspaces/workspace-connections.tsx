import { Fragment, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Table, TableBody, TableHead, TableHeader, TableCell, TableRow } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { reportAgentError } from '@/features/agents/action-error'
import { blockWorkspaceConnection, workspaceConnections, type WorkspaceConnection } from '@/lib/workspace/settings-api'
import { ReadFeedback } from '@/components/read-feedback'

function groupConnections(rows: WorkspaceConnection[]) {
  const groups = new Map<string, WorkspaceConnection[]>()
  for (const row of rows) {
    const id = row.clientId ? 'mcp:' + row.clientId : 'keys'
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return [...groups].map(([id, entries]) => ({
    id,
    name: entries[0].name,
    type: entries[0].type,
    entries,
    users: new Set(entries.map(row => row.ownerId)).size,
    lastUsed: entries.reduce((last, row) => row.lastUsedAt && row.lastUsedAt > last ? row.lastUsedAt : last, ''),
  }))
}

export function WorkspaceConnections({ id }: { id: string }) {
  const client = useQueryClient()
  const [expanded, setExpanded] = useState<string>()
  const queryKey = ['workspaceConnections', id]
  const refresh = () => client.invalidateQueries({ queryKey })
  const query = useQuery({ queryKey, queryFn: () => workspaceConnections(id) })
  const change = useMutation({
    mutationFn: (input: { id: string; blocked: boolean }) => blockWorkspaceConnection(id, input),
    onSuccess: refresh,
    onError: reportAgentError,
  })
  const groups = groupConnections(query.data?.connections ?? [])
  if (!groups.length && !query.isPending && !query.error) return null
  return (
    <section className="space-y-4">
      <h2 className="text-base font-semibold">Connections used here</h2>
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table aria-label="Connections used here">
          <TableHeader>
            <TableRow className="*:text-muted-foreground">
              <TableHead className="pl-4">Application</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Users</TableHead>
              <TableHead>Last used</TableHead>
              <TableHead><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <ReadFeedback query={query} colSpan={5} />
            {groups.map(group => (
              <Fragment key={group.id}>
                <TableRow>
                  <TableCell className="max-w-48 truncate pl-4 font-medium" title={group.name}>{group.name}</TableCell>
                  <TableCell>{group.type}</TableCell>
                  <TableCell>{group.users}</TableCell>
                  <TableCell>{group.lastUsed ? new Date(group.lastUsed).toLocaleDateString() : 'Never'}</TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button size="sm" variant="outline" aria-expanded={expanded === group.id}
                      onClick={() => setExpanded(expanded === group.id ? undefined : group.id)}>
                      {expanded === group.id ? 'Hide' : 'Manage'}
                    </Button>
                  </TableCell>
                </TableRow>
                {expanded === group.id && group.entries.map(row => (
                  <TableRow key={row.id} className="bg-muted/40">
                    <TableCell colSpan={2} className="max-w-52 truncate pl-6" title={row.owner}>
                      {row.owner} <span className="text-xs text-muted-foreground">· {row.id.slice(0, 8)}</span>
                    </TableCell>
                    <TableCell>{row.blocked ? 'Blocked' : accessLabels[row.access] ?? row.access}</TableCell>
                    <TableCell>{row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleDateString() : 'Never'}</TableCell>
                    <TableCell className="pr-4 text-right">
                      <Button size="sm" variant="outline" disabled={change.isPending || query.isError}
                        onClick={() => change.mutate({ id: row.id, blocked: !row.blocked })}>
                        {row.blocked ? 'Unblock' : 'Block'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-sm text-muted-foreground">
        Each block applies only to this workspace and connection. Members can connect other apps or keys.
      </p>
    </section>
  )
}

const accessLabels: Record<string, string> = {
  disabled: 'Disabled',
  view: 'Read only',
  comment: 'Comment',
  edit: 'Read and edit',
}
