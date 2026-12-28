import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { shortcutLabel, shortcuts } from '@/lib/editor/shortcuts'
import { localCommands } from '../search-commands'
import type { LocalFiles } from './use-local-files'

export function OpenItems({ local }: { local: LocalFiles }) {
  return localCommands().map(({ id, action, Icon }) => (
    <DropdownMenuItem key={id} onSelect={() => local.command(action)}>
      <Icon />{shortcuts[id].label}
      <DropdownMenuShortcut className="pl-4">{shortcutLabel(id)}</DropdownMenuShortcut>
    </DropdownMenuItem>
  ))
}

export function OpenLocal({ local, sidebar }: { local: LocalFiles; sidebar?: boolean }) {
  return localCommands().map(({ id, action, Icon }) => {
    const props = { disabled: local.busy, onClick: () => local.command(action) }
    const label = shortcuts[id].label
    return sidebar ? (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton {...props} className="text-subtle-foreground disabled:opacity-100 md:h-7.5">
          <Icon />{label}
          <kbd aria-hidden="true" className="ml-auto font-sans text-xs font-normal text-muted-foreground">
            {shortcutLabel(id)}
          </kbd>
        </SidebarMenuButton>
      </SidebarMenuItem>
    ) : (
      <Button key={id} {...props} size="sm" variant={action === 'newNote' ? 'default' : 'outline'}>
        {label}
      </Button>
    )
  })
}
