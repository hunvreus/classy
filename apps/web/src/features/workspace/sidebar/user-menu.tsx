import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Bell, ChevronRight, LogIn, LogOut, Settings, UserAccount } from '@/components/icons'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useSidebar } from '@/components/ui/sidebar'
import { desktop } from '@/lib/desktop'
import type { WorkspaceUser } from '@/lib/workspace/types'
import { getUserFallback } from '@/lib/workspace/display'
import { AboutDialog } from './about-dialog'
import { SidebarHelpMenu } from './help-menu'

type User = Pick<WorkspaceUser, 'id' | 'name' | 'handle'> & Partial<Pick<WorkspaceUser, 'email' | 'image'>>
type Account = { onSettings?: () => void } & (
  | { currentUser: User; onSignOut: () => void }
  | { currentUser?: undefined; onSignIn: () => void }
)

export type SidebarUserMenuProps = {
  account: Account
  onOpenShortcuts: () => void
  notifications?: { unread: boolean; render: (onNavigate: () => void) => ReactNode }
}

function UnreadDot() {
  return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-editor-caret" />
}

function NotificationsItem({ notifications, onNavigate }: {
  notifications: SidebarUserMenuProps['notifications']
  onNavigate: () => void
}) {
  const { isMobile } = useSidebar()
  const [open, setOpen] = useState(false)
  if (!notifications) return <DropdownMenuItem disabled><Bell />Notifications</DropdownMenuItem>

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <DropdownMenuItem
          aria-description={notifications.unread ? 'Unread notifications' : undefined}
          className="aria-expanded:bg-accent aria-expanded:text-foreground"
          onSelect={event => event.preventDefault()}
          // Radix otherwise refocuses the parent menu as the pointer enters the inbox.
          onPointerMove={open ? event => event.preventDefault() : undefined}
          onPointerLeave={open ? event => event.preventDefault() : undefined}
          onKeyDown={event => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              event.currentTarget.click()
            }
          }}
        >
          <Bell />Notifications
          {notifications.unread && <UnreadDot />}
          <ChevronRight className="ml-auto" />
        </DropdownMenuItem>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Notifications"
        side={isMobile ? 'top' : 'right'}
        sideOffset={8}
        align={isMobile ? 'start' : 'end'}
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto p-0"
        onOpenAutoFocus={event => {
          // Focus the inbox itself so opening it doesn't target Mark all as read.
          if (event.target instanceof HTMLElement) {
            event.preventDefault()
            event.target.focus()
          }
        }}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'ArrowLeft') setOpen(false)
        }}
      >
        {notifications.render(onNavigate)}
      </PopoverContent>
    </Popover>
  )
}

export function SidebarUserMenu({ account, onOpenShortcuts, notifications }: SidebarUserMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const { setOpenMobile } = useSidebar()
  const host = desktop()
  const user = account.currentUser
  const handle = user?.handle ? '@' + user.handle.replace(/^@+/, '') : user?.email
  function openSettings() {
    setOpenMobile(false)
    account.onSettings?.()
  }

  return (
    <>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            className="relative rounded-full p-0 text-subtle-foreground hover:text-sidebar-foreground"
            size="icon"
            variant="ghost"
            title="User menu"
            aria-description={notifications?.unread ? 'Unread notifications' : undefined}
          >
            <Avatar seed={user?.id} size="sm">
              {user?.image && <AvatarImage alt="" src={user.image} />}
              <AvatarFallback aria-hidden="true">
                {user ? getUserFallback(user) : <UserAccount />}
              </AvatarFallback>
            </Avatar>
            {notifications?.unread && (
              <span className="absolute top-0.5 right-0.5 flex rounded-full ring-2 ring-sidebar">
                <UnreadDot />
              </span>
            )}
            <span className="sr-only">User menu</span>
          </Button>
        </DropdownMenuTrigger>
        {/* A closing menu can otherwise dismiss a quick reopen after a dialog. */}
        <DropdownMenuContent
          align="start"
          side="top"
          className="w-64 max-w-[calc(100vw-1rem)] data-closed:animate-none md:w-52"
          collisionPadding={8}
        >
          {user && (
            <DropdownMenuLabel className="px-2 py-1.5 font-normal text-foreground">
              <p className="truncate text-sm font-medium">{user.name || user.handle || 'User'}</p>
              {handle && <p className="truncate text-xs text-subtle-foreground">{handle}</p>}
            </DropdownMenuLabel>
          )}
          {user && <DropdownMenuSeparator />}
          <NotificationsItem notifications={notifications} onNavigate={() => {
            setMenuOpen(false)
            setOpenMobile(false)
          }} />
          {account.onSettings ? (
            <DropdownMenuItem onSelect={openSettings}><Settings />Settings</DropdownMenuItem>
          ) : (
            <DropdownMenuItem asChild>
              <Link to="/settings/preferences" onClick={openSettings}><Settings />Settings</Link>
            </DropdownMenuItem>
          )}
          <SidebarHelpMenu
            onOpenShortcuts={onOpenShortcuts}
            onAbout={host?.classyNativeAbout ? undefined : host?.classyAbout ?? (() => setAboutOpen(true))}
          />
          <DropdownMenuSeparator />
          {account.currentUser ? (
            <DropdownMenuItem onSelect={account.onSignOut}><LogOut />Sign out</DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={account.onSignIn}><LogIn />Sign in</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AboutDialog onOpenChange={setAboutOpen} open={aboutOpen} />
    </>
  )
}
