import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Hash } from '@/components/icons'
import {
  SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem,
  SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar,
} from '@/components/ui/sidebar'
import { blockRevision } from '@/lib/editor/incremental-markdown'
import { documentHeadings, type Heading } from '@/lib/editor/headings'
import { scrollToLine } from '../editor/setup'
import { copyHeadingLink } from '../notes/export'
import { DetailsGroupLabel } from './details-sidebar-shared'

type Label = Omit<Heading, 'line'>
type Section = Label & { children: Section[] }

function outline(headings: Label[]) {
  const roots: Section[] = []
  const stack: Section[] = []
  for (const heading of headings) {
    const section = { ...heading, children: [] }
    while (stack.length && stack.at(-1)!.level >= heading.level) stack.pop()
    const siblings = stack.at(-1)?.children ?? roots
    siblings.push(section)
    stack.push(section)
  }
  return roots
}

type ContentsProps = {
  content: string
  view: RefObject<EditorView | null>
  notePath?: string
}

export function ContentsTab({ content, view, notePath }: ContentsProps) {
  const [labels, setLabels] = useState(() => documentHeadings(content))
  const targets = useRef(labels)
  const last = useRef<{ source: string; revision?: object }>({ source: content })
  useLayoutEffect(() => {
    // React may have a newer snapshot while changing notes or recovering a draft.
    // Only reuse a revision when the editor represents this exact content.
    const state = view.current?.state
    const revision = state && syntaxTreeAvailable(state) && state.doc.length === content.length &&
      state.doc.toString() === content ? blockRevision(syntaxTree(state)) : undefined
    const previous = last.current
    last.current = { source: content, revision }
    if (content === previous.source || (revision && revision === previous.revision)) return
    // Adding a line can move every destination without changing a single button.
    const next = documentHeadings(content)
    targets.current = next
    setLabels(old => old.length === next.length && old.every(({ text, slug, level }, i) =>
      text === next[i].text && slug === next[i].slug && level === next[i].level) ? old : next)
  }, [content, view])
  return <HeadingMenu labels={labels} targets={targets} view={view} notePath={notePath} />
}

type HeadingMenuProps = Omit<ContentsProps, 'content'> & { labels: Label[]; targets: RefObject<Heading[]> }

const HeadingMenu = memo(function HeadingMenu({ labels, targets, view, notePath }: HeadingMenuProps) {
  const { isMobile, setOpenMobile } = useSidebar()
  const sections = useMemo(() => outline(labels), [labels])
  function jump(slug: string) {
    const heading = targets.current.find(item => item.slug === slug)
    if (!heading) return
    if (isMobile) setOpenMobile(false)
    scrollToLine(view.current, heading.line)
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
                <button type="button" onClick={() => jump(section.slug)}><span>{section.text}</span></button>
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
})
