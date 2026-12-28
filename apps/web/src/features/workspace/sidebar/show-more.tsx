import { ChevronDown, ChevronUp } from '@/components/icons'
import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'

export function SidebarShowMore({ expanded, onClick }: { expanded?: boolean; onClick: () => void }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton type="button" aria-expanded={expanded} onClick={onClick}>
        {expanded ? <ChevronUp /> : <ChevronDown />}
        {expanded ? 'Show less' : 'Show more'}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
