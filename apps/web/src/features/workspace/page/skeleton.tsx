import type { ReactNode } from 'react'
import { ChevronsUpDown, Ellipsis, FileText, FolderPlus, PanelLeft, PanelRight, Search, PencilEdit } from '@/components/startup-icons'

import { Skeleton } from '@/components/ui/skeleton'
import { DocumentHeaderRow } from './document-header-row'

export function WorkspaceSkeleton({
  content,
  leftSidebarOpen = true,
}: {
  content?: ReactNode
  leftSidebarOpen?: boolean
}) {
  return (
    <main className="flex min-h-screen bg-sidebar">
      {leftSidebarOpen ? (
        <aside className="hidden w-64 shrink-0 border-r border-sidebar-border bg-sidebar md:flex md:flex-col">
          <div className="space-y-2 p-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-7.5 w-full items-center gap-2 overflow-hidden rounded-md px-2">
                <Skeleton className="size-4 shrink-0 rounded-[4px] bg-sidebar-accent" />
                <Skeleton className="h-3.5 w-28 min-w-0 bg-sidebar-accent" />
                <ChevronsUpDown className="ml-auto size-4 shrink-0 text-sidebar-foreground/30" />
              </div>
            </div>
            <div className="space-y-0.5 text-sm text-sidebar-foreground/30">
              <div className="flex h-7.5 items-center gap-2 px-2">
                <Search className="size-4" />
                Search
              </div>
              <div className="flex h-7.5 items-center gap-2 px-2">
                <PencilEdit className="size-4" />
                New note
              </div>
              <div className="flex h-7.5 items-center gap-2 px-2">
                <FolderPlus className="size-4" />
                New folder
              </div>
            </div>
          </div>

          <div className="flex-1 p-2">
            <div className="space-y-0.5">
              <div className="flex h-7.5 items-center px-2">
                <Skeleton className="h-3 w-16 bg-sidebar-accent" />
              </div>
              <WorkspaceSkeletonRootItem icon={<FileText className="size-4" />} width="w-32" />
              <WorkspaceSkeletonRootItem icon={<FileText className="size-4" />} width="w-24" />
              <WorkspaceSkeletonRootItem icon={<FileText className="size-4" />} width="w-36" />
            </div>
          </div>

          <div className="p-2">
            <div className="flex items-center gap-2 px-2 py-1">
              <div className="flex size-8 items-center justify-center rounded-full">
                <Skeleton className="size-6 shrink-0 rounded-full bg-sidebar-accent" />
              </div>
            </div>
          </div>
        </aside>
      ) : null}

      <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {content ?? (
          <>
            <WorkspaceHeaderSkeleton />
            <WorkspaceContentSkeleton />
          </>
        )}
      </section>
    </main>
  )
}

export function WorkspaceHeaderSkeleton() {
  const icon = 'm-1.5 size-4 text-muted-foreground/35'
  return (
    <DocumentHeaderRow leading={<PanelLeft className={icon} />} details={<PanelRight className={icon} />}>
      <Skeleton className="mx-2 h-3 w-28 @max-xl:hidden" />
      <Skeleton className="mx-2 h-3 w-32 @max-2xl:hidden" />
      <Skeleton className="m-1.5 size-4" />
      <Ellipsis className={icon} />
    </DocumentHeaderRow>
  )
}

export function WorkspaceContentSkeleton() {
  return (
    <div className="flex flex-1 justify-center px-6 pt-8 pb-16">
      <div className="w-full max-w-175 py-1">
        <div className="mb-7 flex h-7 items-center">
          <Skeleton className="h-[21px] w-2/5" />
        </div>
        <div>
          <WorkspaceSkeletonLine width="w-full" />
          <WorkspaceSkeletonLine width="w-full" />
          <WorkspaceSkeletonLine width="w-4/5" />
        </div>
        <div className="mt-7">
          <WorkspaceSkeletonLine width="w-full" />
          <WorkspaceSkeletonLine width="w-full" />
          <WorkspaceSkeletonLine width="w-7/12" />
        </div>
      </div>
    </div>
  )
}

export function WorkspaceDetailsSidebarSkeleton() {
  return (
    <aside className="hidden h-full w-72 shrink-0 border-l border-sidebar-border bg-background md:flex md:flex-col">
      <div className="flex h-11 items-center gap-1 px-2">
        <Skeleton className="size-7 rounded-md bg-sidebar-accent" />
        <Skeleton className="size-7 rounded-md bg-sidebar-accent" />
        <Skeleton className="size-7 rounded-md bg-sidebar-accent" />
        <Skeleton className="size-7 rounded-md bg-sidebar-accent" />
        <Skeleton className="ml-auto size-7 rounded-md bg-sidebar-accent" />
      </div>
      <div className="border-t border-sidebar-border p-2">
        <Skeleton className="mb-2 h-3 w-28 bg-sidebar-accent" />
        <WorkspaceDetailsSkeletonLine width="w-full" />
        <WorkspaceDetailsSkeletonLine width="w-4/5" />
        <WorkspaceDetailsSkeletonLine width="w-2/3" />
      </div>
    </aside>
  )
}

function WorkspaceDetailsSkeletonLine({ width }: { width: string }) {
  return (
    <div className="flex h-8 items-center px-2">
      <Skeleton className={`h-3.5 ${width} bg-sidebar-accent`} />
    </div>
  )
}

function WorkspaceSkeletonLine({ width }: { width: string }) {
  return (
    <div className="flex h-7 items-center">
      <Skeleton className={`h-[21px] ${width}`} />
    </div>
  )
}

function WorkspaceSkeletonRootItem({
  icon,
  width,
}: {
  icon: ReactNode
  width: string
}) {
  return (
    <div className="flex h-7.5 items-center gap-2 rounded-md px-2 text-sidebar-foreground/25">
      {icon}
      <Skeleton className={`h-3.5 ${width} bg-sidebar-accent`} />
    </div>
  )
}
