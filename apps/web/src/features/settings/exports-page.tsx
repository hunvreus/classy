import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { TriangleAlert as AlertTriangle, Blocks, Download, FileText, Folder as FolderIcon, Loader2 } from '@/components/icons'

import { ReadFeedback } from '@/components/read-feedback'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/search-field'
import { NativeSelect } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { exportDownloadUrl, listUserExports, type UserExport } from '@/lib/exports/api'
import { timePerf } from '@/lib/perf'
import { queryKeys } from '@/lib/query'
import { getWorkspaceFallback } from '@/lib/workspace/display'

export function ExportsPage() {
  const [query, setQuery] = useState('')
  const [workspaceFilter, setWorkspaceFilter] = useState('all')
  const exportsQuery = useQuery({
    queryFn: () => timePerf('settings.query.exports', undefined, listUserExports),
    queryKey: queryKeys.userExports(),
    refetchInterval: (query) => {
      const rows = query.state.data?.exports ?? []
      return rows.some((row) => row.export.status === 'queued' || row.export.status === 'running')
        ? 5_000
        : false
    },
    refetchOnWindowFocus: true,
  })

  const rows = exportsQuery.data?.exports ?? []
  const workspaceOptions = useMemo(() => workspaceFilterOptions(rows), [rows])
  const filteredRows = useMemo(
    () => filterRows(rows, { query, workspace: workspaceFilter }),
    [query, rows, workspaceFilter],
  )

  return (
    <div className="min-w-0 space-y-10">
      <header className="scroll-mt-6 space-y-2" id="exports">
        <h1 className="text-2xl font-semibold tracking-tight">Exports</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Exports run in the background. Completed zip files expire automatically.
        </p>
      </header>

      <section className="scroll-mt-6 space-y-3" id="export-history">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <SearchInput
            className="w-full sm:w-64"
            disabled={rows.length === 0}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search exports..."
            value={query}
          />
          <NativeSelect
            aria-label="Filter by workspace"
            className="w-full sm:w-auto"
            disabled={rows.length === 0}
            onChange={(event) => setWorkspaceFilter(event.target.value)}
            value={workspaceFilter}
          >
            <option value="all">All workspaces</option>
            {workspaceOptions.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Name</TableHead>
                <TableHead>Workspace</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-36 pr-4 text-right" />
              </TableRow>
            </TableHeader>
            <TableBody>
              <ReadFeedback
                query={exportsQuery}
                colSpan={4}
                emptyTitle={filteredRows.length ? undefined : rows.length === 0 ? 'No exports yet' : 'No matching exports'}
              />
              {filteredRows.map((row) => (
                <TableRow className="h-14" key={row.export.id}>
                  <TableCell className="min-w-0 pl-4">
                    <ExportName row={row} />
                  </TableCell>
                  <TableCell className="min-w-0">
                    <WorkspaceName row={row} />
                  </TableCell>
                  <TableCell>{formatDate(row.export.createdAt)}</TableCell>
                  <TableCell className="pr-4 text-right">
                    <DownloadState row={row} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  )
}

function ExportName({ row }: { row: UserExport }) {
  const Icon = exportIcon(row.export.scope)

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{row.export.name}</span>
      </div>
      {row.resource.parentPath ? (
        <div className="mt-1 truncate pl-6 text-xs text-muted-foreground">{row.resource.parentPath}</div>
      ) : null}
    </div>
  )
}

function WorkspaceName({ row }: { row: UserExport }) {
  const content = (
    <>
      <WorkspaceAvatar row={row} />
      <span className="truncate">{row.workspace.name}</span>
    </>
  )

  if (!row.workspace.accessible) {
    return (
      <div className="flex min-w-0 items-center gap-2 opacity-50">
        {content}
      </div>
    )
  }

  return (
    <Link
      className="flex min-w-0 items-center gap-2 hover:underline"
      params={{ workspaceHandle: row.workspace.handle }}
      to="/$workspaceHandle"
    >
      {content}
    </Link>
  )
}

function WorkspaceAvatar({ row }: { row: UserExport }) {
  return (
    <Avatar seed={row.workspace.id} shape="square" size="xxs" tone="muted">
      <AvatarImage alt={row.workspace.name} src={row.workspace.image ?? undefined} />
      <AvatarFallback>{getWorkspaceFallback(row.workspace.name)}</AvatarFallback>
    </Avatar>
  )
}

function DownloadState({ row }: { row: UserExport }) {
  const status = row.export.status

  if (status === 'queued' || status === 'running') {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        Preparing
      </span>
    )
  }

  if (status === 'failed') {
    return (
      <Button disabled size="sm" variant="outline">
        <AlertTriangle data-icon="inline-start" className="size-3.5" />
        Export failed
      </Button>
    )
  }

  if (status === 'expired') {
    return <span className="text-sm text-muted-foreground">Expired</span>
  }

  if (status === 'canceled') {
    return <span className="text-sm text-muted-foreground">Canceled</span>
  }

  if (status === 'done') {
    if (!row.workspace.accessible) {
      return (
        <Button disabled size="sm" variant="outline">
          <Download data-icon="inline-start" />
          Download
        </Button>
      )
    }

    return (
      <Button asChild size="sm" variant="outline">
        <a download href={exportDownloadUrl(row.export)}>
          <Download data-icon="inline-start" />
          Download
        </a>
      </Button>
    )
  }

  return null
}

function workspaceFilterOptions(rows: Array<UserExport>) {
  return Array.from(
    rows.reduce((workspaces, row) => {
      if (!workspaces.has(row.workspace.id)) {
        workspaces.set(row.workspace.id, {
          id: row.workspace.id,
          name: row.workspace.name,
        })
      }
      return workspaces
    }, new Map<string, { id: string; name: string }>()).values(),
  ).sort((left, right) => left.name.localeCompare(right.name))
}

function filterRows(
  rows: Array<UserExport>,
  filters: { query: string; workspace: string },
) {
  const query = filters.query.trim().toLowerCase()

  return rows.filter((row) => {
    if (filters.workspace !== 'all' && row.workspace.id !== filters.workspace) {
      return false
    }
    if (!query) {
      return true
    }

    return [
      row.export.name,
      row.resource.parentPath,
      row.workspace.name,
      row.export.format,
      row.export.status,
    ].some((value) => value?.toLowerCase().includes(query))
  })
}

function exportIcon(scope: string) {
  if (scope === 'workspace') {
    return Blocks
  }
  if (scope === 'folder') {
    return FolderIcon
  }
  return FileText
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}
