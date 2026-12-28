import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleX, Loader2, TriangleAlert } from '@/components/icons'

import { ReadFeedback, type ReadState } from '@/components/read-feedback'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { SearchInput } from '@/components/search-field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { WorkspaceImportMenu } from '@/features/workspace/imports/import-dialog'
import { listWorkspaceImports, type ImportArtifact } from '@/lib/imports/api'
import { queryKeys } from '@/lib/query'
import { WorkspaceEntryIcon } from '@/lib/workspace/file-icons'
import { loadWorkspaceEntries } from '@/lib/workspace/tree-api'

type WorkspaceImportsSectionProps = {
  workspaceId: string
}

export function WorkspaceImportsSection({ workspaceId }: WorkspaceImportsSectionProps) {
  const importsQuery = useQuery({
    queryFn: () => listWorkspaceImports(workspaceId),
    queryKey: queryKeys.workspaceImports(workspaceId),
    refetchInterval: (query) => {
      const rows = query.state.data?.imports ?? []
      return rows.some((row) => row.status === 'queued' || row.status === 'running')
        ? 5_000
        : false
    },
    refetchOnWindowFocus: true,
  })
  const entriesQuery = useQuery({
    queryFn: () => loadWorkspaceEntries(workspaceId),
    queryKey: queryKeys.workspaceEntries(workspaceId),
  })
  const rows = (importsQuery.data?.imports ?? []).filter((row) => row.source !== 'files')
  const folders = entriesQuery.data?.folders ?? []

  return (
    <section className="scroll-mt-6 space-y-4" id="imports">
      <h2 className="text-base font-semibold">Import</h2>

      <ReadFeedback query={entriesQuery} />
      <RecentImports
        importsQuery={importsQuery}
        actions={entriesQuery.data && <WorkspaceImportMenu folders={folders} workspaceId={workspaceId} />}
        imports={rows}
      />
    </section>
  )
}

function RecentImports({
  importsQuery,
  actions,
  imports,
}: {
  importsQuery: ReadState
  actions: ReactNode
  imports: Array<ImportArtifact>
}) {
  const [query, setQuery] = useState('')
  const [logsDialog, setLogsDialog] = useState<ImportLogsDialogData | null>(null)
  const filteredImports = useMemo(() => filterImports(imports, query), [imports, query])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          className="w-full sm:w-64"
          disabled={imports.length === 0}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search imports..."
          value={query}
        />
        <div className="ml-auto">{actions}</div>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Status</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Filename</TableHead>
              <TableHead>Imported</TableHead>
              <TableHead>Started</TableHead>
              <TableHead className="w-28 pr-4 text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            <ReadFeedback
              query={importsQuery}
              colSpan={6}
              emptyTitle={filteredImports.length ? undefined : imports.length === 0 ? 'No imports yet' : 'No matching imports'}
            />
            {filteredImports.map((item) => (
              <TableRow className="h-14" key={item.id}>
                <TableCell className="pl-4">
                  <ImportStatusBadge status={item.status} />
                </TableCell>
                <TableCell>
                  <span className="font-medium">{sourceLabel(item.source)}</span>
                </TableCell>
                <TableCell className="min-w-0">
                  <span className="block truncate text-sm text-muted-foreground">{item.originalFileName}</span>
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {importCountLabel(item)}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">{formatDate(item.createdAt)}</TableCell>
                <TableCell className="pr-4 text-right">
                  <ImportLogsButton item={item} onOpen={setLogsDialog} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ImportLogsDialog
        data={logsDialog}
        onOpenChange={(open) => {
          if (!open) {
            setLogsDialog(null)
          }
        }}
      />
    </div>
  )
}

function sourceLabel(source: ImportArtifact['source']) {
  if (source === 'files') {
    return 'Files'
  }
  if (source === 'markdown') {
    return 'Markdown'
  }
  if (source === 'obsidian') {
    return 'Obsidian vault'
  }
  return source
}

function statusBadge(status: ImportArtifact['status']) {
  if (status === 'failed') {
    return 'destructive'
  }
  return 'secondary'
}

function ImportStatusBadge({ status }: { status: ImportArtifact['status'] }) {
  if (status === 'queued' || status === 'running') {
    return (
      <Badge variant="outline">
        <Loader2 className="animate-spin" />
        In progress
      </Badge>
    )
  }

  return <Badge variant={statusBadge(status)}>{importStatusLabel(status)}</Badge>
}

type ImportLog = {
  level: 'error' | 'warning'
  message: string
  path?: string | null
}

type ImportLogsDialogData = {
  fileName: string
  logs: Array<ImportLog>
}

function ImportLogsButton({
  item,
  onOpen,
}: {
  item: ImportArtifact
  onOpen: (data: ImportLogsDialogData) => void
}) {
  const logs = importLogs(item)

  return (
    <Button
      disabled={logs.length === 0}
      onClick={() => onOpen({ fileName: item.originalFileName, logs })}
      size="sm"
      type="button"
      variant="outline"
    >
      See logs
    </Button>
  )
}

function ImportLogsDialog({
  data,
  onOpenChange,
}: {
  data: ImportLogsDialogData | null
  onOpenChange: (open: boolean) => void
}) {
  const logs = data?.logs ?? []

  return (
    <Dialog onOpenChange={onOpenChange} open={Boolean(data)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import logs</DialogTitle>
          <DialogDescription>
            Review warnings and errors from this import.
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-4 max-h-[45dvh] overflow-y-auto scrollbar scrollbar-thin px-4">
          <div className="divide-y divide-border">
            {logs.map((log, index) => (
              <div className="flex gap-3 py-3 text-sm" key={`${log.level}:${log.path ?? 'log'}:${index}`}>
                <div className="mt-0.5 shrink-0">
                  {log.level === 'error' ? (
                    <CircleX className="size-4 text-destructive" />
                  ) : (
                    <TriangleAlert className="size-4 text-amber-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-foreground">
                    {log.message}
                  </p>
                  <div className="flex items-start gap-1.5 text-muted-foreground">
                    <WorkspaceEntryIcon name={log.path || data?.fileName} className="mt-0.5 size-4 shrink-0" />
                    <span className="break-all">{log.path || data?.fileName || '-'}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function importLogs(item: ImportArtifact) {
  const logs: Array<ImportLog> = []

  if (item.error) {
    logs.push({
      level: 'error',
      message: item.error,
    })
  }

  for (const warning of item.report.warnings ?? []) {
    logs.push({
      level: 'warning',
      message: warning.message,
      path: warning.path,
    })
  }

  return logs
}

function filterImports(imports: Array<ImportArtifact>, query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return imports
  }

  return imports.filter((item) => importSearchText(item).includes(needle))
}

function importSearchText(item: ImportArtifact) {
  const warnings = item.report.warnings ?? []
  return [
    sourceLabel(item.source),
    item.originalFileName,
    importStatusLabel(item.status),
    importCountLabel(item),
    formatDate(item.createdAt),
    item.error ?? '',
    ...warnings.flatMap((warning) => [warning.path ?? '', warning.message]),
  ].join(' ').toLowerCase()
}

function importCountLabel(item: ImportArtifact) {
  const notes = item.counts.notes ?? 0
  const attachments = item.counts.attachments ?? 0
  if (notes === 0 && attachments === 0) {
    return 'Pending'
  }
  return `${notes} notes · ${attachments} files`
}

function importStatusLabel(status: ImportArtifact['status']) {
  if (status === 'queued' || status === 'running') {
    return 'In progress'
  }
  return status === 'done' ? 'Complete' : 'Failed'
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}
