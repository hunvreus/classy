import type { ReactElement } from 'react'

import { ReadFeedback, type ReadState } from '@/components/read-feedback'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

const columns = {
  users: [
    ['User', 'h-8 w-56'], ['Email', 'h-4 w-48'], ['Status', 'h-5 w-16'],
    ['Teams', 'h-4 w-8'], ['Created', 'h-4 w-24'], ['Action', 'ml-auto h-8 w-40'],
  ],
  workspaces: [
    ['Workspace', 'h-8 w-56'], ['Status', 'h-5 w-16'], ['Owner', 'h-8 w-44'],
    ['Members', 'h-4 w-8'], ['Files', 'h-4 w-8'], ['Notes', 'h-4 w-8'],
    ['Created', 'h-4 w-24'], ['Action', 'ml-auto h-8 w-40'],
  ],
  logs: [
    ['Action', 'h-5 w-28'], ['Actor', 'h-8 w-56'], ['Source', 'h-5 w-16'],
    ['Scope', 'h-8 w-36'], ['Target', 'h-8 w-44'], ['Reason', 'h-4 w-64'], ['Created', 'ml-auto h-4 w-32'],
  ],
} as const

export type AdminTab = keyof typeof columns

type AdminTableProps = {
  kind: AdminTab
  query: ReadState
  filtered: boolean
  children: ReactElement[]
}

export function AdminTable({ kind, query, filtered, children }: AdminTableProps) {
  const headers = columns[kind]
  const emptyTitle = filtered ? `No matching ${kind}` : `No ${kind} yet`

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            {headers.map(([label]) => (
              <TableHead key={label} className={cn(
                'first:pl-4 last:pr-4',
                kind !== 'logs' && label === 'Action' && 'w-72 text-right',
              )}>
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {query.isPending ? Array.from({ length: 5 }, (_, index) => (
            <TableRow className="h-14" key={index}>
              {headers.map(([label, size]) => (
                <TableCell key={label} className="first:pl-4 last:pr-4"><Skeleton className={size} /></TableCell>
              ))}
            </TableRow>
          )) : (
            <>
              <ReadFeedback query={query} colSpan={headers.length} emptyTitle={children.length ? undefined : emptyTitle} />
              {children}
            </>
          )}
        </TableBody>
      </Table>
    </div>
  )
}
