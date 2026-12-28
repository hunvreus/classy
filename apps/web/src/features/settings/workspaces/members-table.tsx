import type { ReactNode } from 'react'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

export function MembersTable({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table aria-label="Members" className="table-fixed @max-md:block">
        <TableHeader className="@max-md:sr-only">
          <TableRow className="*:text-muted-foreground">
            <TableHead className="pl-4">Member</TableHead>
            <TableHead className="hidden w-32 @2xl:table-cell">Handle</TableHead>
            <TableHead className="hidden w-24 @2xl:table-cell">Status</TableHead>
            <TableHead className="w-32">Role</TableHead>
            <TableHead className="w-14"><span className="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-md:block @max-md:[&>tr]:grid">{children}</TableBody>
      </Table>
    </div>
  )
}

type MemberRowProps = {
  avatar: ReactNode
  identity: ReactNode
  handle: ReactNode
  status: ReactNode
  role: ReactNode
  actions: ReactNode
}

export function MemberRow({ avatar, identity, handle, status, role, actions }: MemberRowProps) {
  return (
    <TableRow className="@max-md:grid-cols-[minmax(0,1fr)_auto] @max-md:p-4 @max-md:[&>td]:p-0 @max-md:gap-3">
      <TableCell className="pl-4 whitespace-normal [overflow-wrap:anywhere] @max-md:col-span-full">
        <div className="flex items-center gap-3">
          {avatar}
          <div className="min-w-0 space-y-1">
            {identity}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground @2xl:hidden">
              {handle && <span>{handle}</span>}
              {status}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] @2xl:table-cell">
        {handle ?? <span className="text-muted-foreground">–</span>}
      </TableCell>
      <TableCell className="hidden @2xl:table-cell">{status}</TableCell>
      <TableCell>{role}</TableCell>
      <TableCell className="pr-4 text-right">{actions}</TableCell>
    </TableRow>
  )
}
