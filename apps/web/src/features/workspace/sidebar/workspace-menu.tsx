import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, Computer, ChevronsUpDown } from '@/components/icons'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { getWorkspaceFallback } from '@/lib/workspace/display'
import type { WorkspaceSummary } from '@/lib/workspace/types'

type Workspace = Pick<WorkspaceSummary, 'id' | 'name' | 'handle'> & Partial<Pick<WorkspaceSummary, 'image'>>

type WorkspaceMenuProps = {
  workspaces: Workspace[]
  settings?: ReactNode
  children?: ReactNode
} & (
  | { activeWorkspaceId: string; onLocal?: () => void; onWorkspace?: never }
  | { activeWorkspaceId?: never; onLocal?: never; onWorkspace: (handle: string) => void }
)

function WorkspaceLabel({ workspace }: { workspace?: Workspace }) {
  const name = workspace?.name ?? 'Workspace'
  return (
    <>
      <Avatar key={workspace?.id} seed={workspace?.id} shape="square" size="xxs" tone="muted">
        {workspace?.image && <AvatarImage alt="" src={workspace.image} />}
        <AvatarFallback aria-hidden="true">{getWorkspaceFallback(name)}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1 truncate">{name}</span>
    </>
  )
}

export function WorkspaceMenu({ activeWorkspaceId, workspaces, onLocal, onWorkspace, settings, children }: WorkspaceMenuProps) {
  const label = onWorkspace
    ? <><Computer /><span className="flex-1 truncate">Local files</span></>
    : <WorkspaceLabel workspace={workspaces.find(item => item.id === activeWorkspaceId) ?? workspaces[0]} />
  if (onWorkspace && !workspaces.length && !children && !settings) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild className="md:h-7.5">
            <div className="pointer-events-none">{label}</div>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton className="md:h-7.5" type="button">
              {label}
              <ChevronsUpDown className="ml-auto opacity-50" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)] rounded-lg" sideOffset={4}>
            {(onLocal || onWorkspace) && (
              <>
                <DropdownMenuItem aria-current={onWorkspace ? 'page' : undefined} onSelect={onLocal}>
                  <Computer />Local files{onWorkspace && <Check className="ml-auto" />}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {!onLocal && settings && <>{settings}<DropdownMenuSeparator /></>}
            {workspaces.length > 0 && (
              <DropdownMenuGroup>
                {workspaces.map(item => {
                  const label = <WorkspaceLabel workspace={item} />
                  if (item.id === activeWorkspaceId) {
                    return (
                      <DropdownMenuItem key={item.id} aria-current="page" onSelect={event => event.preventDefault()}>
                        {label}<Check />
                      </DropdownMenuItem>
                    )
                  }
                  return onWorkspace ? (
                    <DropdownMenuItem key={item.id} onSelect={() => onWorkspace(item.handle)}>{label}</DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem key={item.id} asChild>
                      <Link params={{ workspaceHandle: item.handle }} to="/$workspaceHandle">{label}</Link>
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuGroup>
            )}
            {(children || (onLocal && settings)) && workspaces.length > 0 && <DropdownMenuSeparator />}
            {onLocal && settings}
            {children}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
