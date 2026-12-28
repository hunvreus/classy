import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Ellipsis, Plus } from '@/components/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SidebarMenuAction, SidebarMenuItem } from '@/components/ui/sidebar'
import { cn } from '@/lib/utils'
import type { SidebarSection } from '@/lib/user/config'

export type Section = SidebarSection
export type SectionOrder = { sections: Section[]; move: (section: Section, delta: -1 | 1) => void }

// A new note or inline folder name may already have focus when the menu finishes closing.
export function preserveInputFocus(event: Event) {
  const active = document.activeElement
  if (active instanceof HTMLInputElement || (active instanceof HTMLElement && active.isContentEditable)) {
    event.preventDefault()
  }
}

type SectionMenuProps = { label: string; disabled?: boolean } & (
  | { children: ReactNode; add?: boolean; onSelect?: never }
  | { children?: never; add: true; onSelect: () => void }
)

export function SectionMenu({ label, add, disabled, children, onSelect }: SectionMenuProps) {
  const button = (
    <SidebarMenuAction
      aria-label={label}
      disabled={disabled}
      showOnHover
      className={cn(
        'top-0 h-full w-8 text-muted-foreground md:pointer-coarse:opacity-100 md:[@media(hover:none)]:opacity-100 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:bg-sidebar-accent focus-visible:text-sidebar-accent-foreground aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground',
        add ? 'right-8' : 'right-0',
      )}
      draggable={false}
      onClick={event => {
        event.stopPropagation()
        onSelect?.()
      }}
      onDragStart={event => event.preventDefault()}
      onPointerDown={event => event.stopPropagation()}
      type="button"
    >
      {add ? <Plus /> : <Ellipsis />}
    </SidebarMenuAction>
  )
  if (onSelect) return button
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      {/* Restore focus immediately so closing one menu can't dismiss the next one. */}
      <DropdownMenuContent align="start" onCloseAutoFocus={preserveInputFocus} className="w-max min-w-56 whitespace-nowrap data-closed:animate-none">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SectionHeader({ title, active, add, children }: {
  title: string
  active?: boolean
  add?: ReactNode
  children: ReactNode
}) {
  return (
    <SidebarMenuItem>
      <div className="group/section-header relative min-w-0">
        <div className={cn(
          'flex h-8 min-w-0 items-center rounded-md px-2 pr-8 text-xs font-medium text-muted-foreground transition-colors group-hover/section-header:bg-sidebar-accent group-hover/section-header:text-sidebar-accent-foreground group-has-data-[state=open]/section-header:bg-sidebar-accent group-has-data-[state=open]/section-header:text-sidebar-accent-foreground md:h-7.5',
          add && 'pr-16',
          active && 'bg-sidebar-accent text-sidebar-accent-foreground',
        )}>
          <span className="min-w-0 flex-1 truncate">{title}</span>
        </div>
        {add}
        <SectionMenu label={title + ' options'}>{children}</SectionMenu>
      </div>
    </SidebarMenuItem>
  )
}

export function MoveSectionItems({ section, order }: { section: Section; order: SectionOrder }) {
  const index = order.sections.indexOf(section)
  return (
    <>
      <DropdownMenuItem disabled={index <= 0} onSelect={() => order.move(section, -1)}>
        <ArrowUp /> Move up
      </DropdownMenuItem>
      <DropdownMenuItem disabled={index === order.sections.length - 1} onSelect={() => order.move(section, 1)}>
        <ArrowDown /> Move down
      </DropdownMenuItem>
    </>
  )
}
