import type { ReactNode } from 'react'
import { DesktopServer } from '@/components/desktop-server'
import { Search } from '@/components/icons'
import { SidebarHeader, SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import type { DesktopHost } from '@/lib/desktop'
import { shortcutLabel } from '@/lib/editor/shortcuts'
import { cn } from '@/lib/utils'
import { SidebarUserMenu, type SidebarUserMenuProps } from './user-menu'

export function WorkspaceSidebarHeader({ scrolled, picker, onSearch, children }: {
  scrolled: boolean
  picker: ReactNode
  onSearch: () => void
  children: ReactNode
}) {
  return (
    <SidebarHeader className={cn('gap-2 border-b', scrolled ? 'border-sidebar-border' : 'border-transparent')}>
      <div className="flex min-w-0 items-center gap-2">{picker}</div>
      <SidebarMenu className="gap-0.5">
        <SidebarMenuItem>
          <SidebarMenuButton className="text-subtle-foreground md:h-7.5" onClick={onSearch} type="button">
            <Search />Search
            <kbd aria-hidden="true" className="ml-auto font-sans text-xs font-normal text-muted-foreground">
              {shortcutLabel('search')}
            </kbd>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {children}
      </SidebarMenu>
    </SidebarHeader>
  )
}

export type SidebarFooterOptions = Pick<SidebarUserMenuProps, 'account' | 'notifications'> & {
  server?: DesktopHost
}

export function WorkspaceSidebarFooter({ moreBelow, sync, server, ...menu }: SidebarFooterOptions & {
  moreBelow: boolean
  onOpenShortcuts: () => void
  sync?: ReactNode
}) {
  return (
    <SidebarFooter className={cn('border-t py-1 pl-3', moreBelow ? 'border-sidebar-border' : 'border-transparent')}>
      {sync}
      <div className="flex min-w-0 items-center gap-2">
        <SidebarUserMenu {...menu} />
        {server && <DesktopServer sidebar server={server} />}
      </div>
    </SidebarFooter>
  )
}
