import type { EditorView } from '@codemirror/view'
import { useMemo, type ReactNode, type RefObject } from 'react'
import { Hash } from '@/components/icons'
import {
  SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar,
} from '@/components/ui/sidebar'
import { documentHeadings, type Heading } from '@/lib/editor/headings'
import { scrollToLine } from '../editor/setup'
import { copyHeadingLink } from '../notes/export'
import { DetailsGroupLabel } from './details-sidebar-shared'

type Section = Heading & { children: Section[] }

function outline(content: string) {
  const roots: Section[] = []
  const stack: Section[] = []
  for (const heading of documentHeadings(content)) {
    const section = { ...heading, children: [] }
    while (stack.length && stack.at(-1)!.level >= heading.level) stack.pop()
    const siblings = stack.at(-1)?.children ?? roots
    siblings.push(section)
    stack.push(section)
  }
  return roots
}

export function ContentsTab({ content, view, notePath }: {
  content: string
  view: RefObject<EditorView | null>
  notePath?: string
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const sections = useMemo(() => outline(content), [content])
  function jump(line: number) {
    if (isMobile) setOpenMobile(false)
    scrollToLine(view.current, line)
  }

  function render(sections: Section[], nested = false): ReactNode {
    const Item = nested ? SidebarMenuSubItem : SidebarMenuItem
    const Menu = nested ? SidebarMenuSub : SidebarMenu
    const Button = nested ? SidebarMenuSubButton : SidebarMenuButton
    return (
      <Menu>
        {sections.map(section => (
          <Item key={section.slug}>
            <div className="relative">
              <Button asChild className={notePath ? 'pr-8' : undefined}>
                <button type="button" onClick={() => jump(section.line)}><span>{section.text}</span></button>
              </Button>
              {notePath && (
                <SidebarMenuAction type="button" title="Copy link to heading"
                  aria-label={'Copy link to ' + section.text}
                  className="copy-heading-link text-muted-foreground"
                  onClick={() => copyHeadingLink(notePath, section.slug)}>
                  <Hash />
                </SidebarMenuAction>
              )}
            </div>
            {section.children.length > 0 && render(section.children, true)}
          </Item>
        ))}
      </Menu>
    )
  }

  return (
    <SidebarGroup>
      <DetailsGroupLabel>Table of contents</DetailsGroupLabel>
      <SidebarGroupContent>{render(sections)}</SidebarGroupContent>
    </SidebarGroup>
  )
}
