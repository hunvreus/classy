import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { ArrowLeft, Blocks, Connect, Download, Settings2, UserAccount } from '@/components/icons'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSidebarScroll } from '@/features/workspace/scroll'
import { ShortcutsDialog, useWorkspaceShortcut } from '@/features/workspace/shortcuts'
import { WorkspaceSidebarFooter, type SidebarFooterOptions } from '@/features/workspace/sidebar/navigation'
import { getWorkspaceFallback } from '@/lib/workspace/display'
import { cn } from '@/lib/utils'

const pages = [
  { path: '/settings/account', label: 'Account', icon: UserAccount },
  { path: '/settings/connections', label: 'Connections', icon: Connect },
  { path: '/settings/workspaces', label: 'Workspaces', icon: Blocks },
  { path: '/settings/preferences', label: 'Preferences', icon: Settings2 },
  { path: '/settings/exports', label: 'Exports', icon: Download },
] as const

export type SettingsPath = typeof pages[number]['path']
type Workspace = { id: string; name: string; image?: string | null }

type SettingsNavigationProps = {
  pathname: string
  back: (label: ReactNode) => ReactElement
  link: (path: SettingsPath, label: ReactNode) => ReactElement
  local?: boolean
  footer: SidebarFooterOptions
  workspaces?: Workspace[]
  workspaceError?: ReactNode
  workspaceLink: (id: string, label: ReactNode) => ReactElement
  children: ReactNode
}

// The same sidebar is rendered in the app and in the bundled, trusted desktop view.
export function SettingsNavigation({
  pathname, back, link, local, footer, workspaces, workspaceError, workspaceLink, children,
}: SettingsNavigationProps) {
  const { attachContent, contentScrolled, moreBelow } = useSidebarScroll()
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const showShortcuts = () => setShortcutsOpen(true)
  useWorkspaceShortcut('help', showShortcuts)
  const signedIn = !!footer.account.currentUser
  const [atTop, setAtTop] = useState(true)
  useEffect(() => {
    const update = () => setAtTop((window.scrollY || document.documentElement.scrollTop) <= 0)
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [])

  return (
    <TooltipProvider>
      <SidebarProvider defaultOpen>
        {shortcutsOpen && <ShortcutsDialog local={local} onOpenChange={setShortcutsOpen} />}
        <Sidebar>
          <SidebarHeader className={cn('border-b', contentScrolled ? 'border-sidebar-border' : 'border-transparent')}>
            <SidebarMenu className="gap-1">
              <SidebarMenuItem>
                <SidebarMenuButton asChild>
                  {back(<><ArrowLeft /><span>Back to app</span></>)}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>
          <SidebarContent ref={attachContent}>
            <div className="shrink-0">
              <SidebarGroup>
                <SidebarGroupContent>
                  <SidebarMenu className="gap-1">
                    {pages.map(({ path, label, icon: Icon }) => {
                      const content = <><Icon /><span>{label}</span></>
                      return (
                        <SidebarMenuItem key={path}>
                          <SidebarMenuButton asChild isActive={pathname === path}>
                            {!signedIn && path !== '/settings/preferences' ? <button type="button" disabled>{content}</button> : link(path, content)}
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
              {signedIn && <SidebarGroup>
                <SidebarGroupLabel className="text-muted-foreground">Workspaces</SidebarGroupLabel>
                <SidebarGroupContent>
                  {workspaceError}
                  <SidebarMenu className="gap-1">
                    {workspaces?.map(workspace => (
                      <SidebarMenuItem key={workspace.id}>
                        <SidebarMenuButton asChild isActive={pathname === '/settings/workspaces/' + workspace.id}>
                          {workspaceLink(workspace.id, <>
                            <Avatar seed={workspace.id} shape="square" size="xxs" tone="muted">
                              <AvatarImage alt={workspace.name} src={workspace.image ?? undefined} />
                              <AvatarFallback>{getWorkspaceFallback(workspace.name)}</AvatarFallback>
                            </Avatar>
                            <span>{workspace.name}</span>
                          </>)}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )) ?? ['w-28', 'w-20', 'w-32'].map(width => (
                      <SidebarMenuItem key={width}>
                        <div className="flex h-8 items-center gap-2 rounded-md px-2">
                          <Skeleton className="size-4 shrink-0 rounded-[4px] bg-sidebar-accent" />
                          <Skeleton className={cn('h-3.5 bg-sidebar-accent', width)} />
                        </div>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>}
            </div>
          </SidebarContent>
          <WorkspaceSidebarFooter {...footer} moreBelow={moreBelow} onOpenShortcuts={showShortcuts} />
        </Sidebar>
        <SidebarInset className="flex min-h-svh min-w-0 flex-col">
          <div className={cn('sticky top-0 z-20 flex h-11 items-center border-b bg-background px-3',
            atTop ? 'border-transparent' : 'border-border')}>
            <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
          </div>
          <main className="mx-auto w-full min-w-0 max-w-3xl flex-1 px-5 py-6 sm:px-8">{children}</main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
