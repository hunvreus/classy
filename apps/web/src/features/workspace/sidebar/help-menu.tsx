import { ArrowUpRight, BookOpen, ChevronDown, HelpSquare, Info, Mail, MessagesSquare } from '@/components/icons'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useSidebar } from '@/components/ui/sidebar'
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { shortcuts } from '@/lib/editor/shortcuts'
import { ShortcutHint, ShortcutsIcon } from '../shortcuts'
import { helpLinks } from './help-links'

const resources = [
  { label: 'Documentation', href: helpLinks.docs, Icon: BookOpen },
  { label: 'Support', href: helpLinks.support, Icon: Mail },
  { label: 'Community', href: helpLinks.community, Icon: MessagesSquare },
]

export function SidebarHelpMenu({ onOpenShortcuts, onAbout }: {
  onOpenShortcuts: () => void
  onAbout?: () => void
}) {
  const { isMobile } = useSidebar()
  const items = (
    <>
      <DropdownMenuItem className="gap-2" onSelect={onOpenShortcuts}>
        <ShortcutsIcon />
        {shortcuts.help.label}
        <ShortcutHint id="help" />
      </DropdownMenuItem>
      {resources.map(({ label, href, Icon }) => (
        <DropdownMenuItem key={label} asChild>
          <a href={href} rel="noreferrer noopener" target="_blank">
            <Icon />{label}
            <ArrowUpRight className="ml-auto size-3 opacity-50" />
          </a>
        </DropdownMenuItem>
      ))}
      {onAbout && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onAbout}><Info />About Classy</DropdownMenuItem>
        </>
      )}
    </>
  )

  if (isMobile) {
    return (
      <Collapsible>
        <CollapsibleTrigger asChild>
          <DropdownMenuItem onSelect={event => event.preventDefault()}>
            <HelpSquare />Help<ChevronDown className="ml-auto in-aria-expanded:rotate-180" />
          </DropdownMenuItem>
        </CollapsibleTrigger>
        <CollapsibleContent className="pl-4">{items}</CollapsibleContent>
      </Collapsible>
    )
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger><HelpSquare />Help</DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent collisionPadding={8} sideOffset={8} className="w-max">{items}</DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}
