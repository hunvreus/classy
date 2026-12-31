import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useState, type KeyboardEventHandler, type ReactNode } from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { useIsMobile } from '@/hooks/use-mobile'
import { loadStoredBool, saveStoredBool } from '@/lib/browser-storage'
import { DetailsSidebar, type DocumentTab, type DocumentTabs } from '../details/document-details'
import type { ScrollChange } from '../scroll'
import { FocusMode } from '../sidebars'
import { RIGHT_SIDEBAR_DEFAULT_OPEN } from '../state/sidebar-storage'
import { DocumentHeader, type DocumentHeaderOptions } from './document-header'
import { WorkspaceDetailsSidebarSkeleton } from './skeleton'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function useDetailsPanel(storageKey: string, markdown: boolean) {
  const mobile = useIsMobile()
  const focus = useContext(FocusMode)
  const [desktopOpen, setDesktopOpen] = useState(RIGHT_SIDEBAR_DEFAULT_OPEN)
  const [openMobile, onOpenMobileChange] = useState(false)
  const [noteTab, setNoteTab] = useState<DocumentTab>('contents')
  const [fileTab, setFileTab] = useState<DocumentTab>('details')
  useClientLayoutEffect(() => {
    setDesktopOpen(loadStoredBool(storageKey, RIGHT_SIDEBAR_DEFAULT_OPEN))
  }, [storageKey])
  const setFocus = focus?.setActive
  const onOpenChange = useCallback((open: boolean) => {
    if (open) setFocus?.(false)
    setDesktopOpen(open)
    saveStoredBool(storageKey, open)
  }, [setFocus, storageKey])
  const open = mobile ? openMobile : !focus?.active && desktopOpen
  const setOpen = mobile ? onOpenMobileChange : onOpenChange
  const select = markdown ? setNoteTab : setFileTab
  return {
    open,
    tab: markdown ? noteTab : fileTab,
    select,
    show(tab: DocumentTab) {
      select(tab)
      setOpen(true)
    },
    toggle() {
      if (!open && !markdown) setFileTab('details')
      setOpen(!open)
    },
    controls: { open: true, onOpenChange, openMobile, onOpenMobileChange },
  }
}

export type DocumentLayoutProps = {
  header: DocumentHeaderOptions
  preview: boolean
  panel: ReturnType<typeof useDetailsPanel>
  tabs?: DocumentTabs
  children: (onScrollChange: ScrollChange) => ReactNode
  onKeyDown?: KeyboardEventHandler<HTMLElement>
}

export function DocumentLayout({ header, preview, panel, tabs, children, onKeyDown }: DocumentLayoutProps) {
  const [scrolled, setScrolled] = useState(false)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      <section
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label={preview ? 'File viewer' : undefined}
        onKeyDown={onKeyDown}
      >
        <DocumentHeader
          {...header}
          withBorder={scrolled}
          details={tabs && {
            open: panel.open,
            toggle: panel.toggle,
            showUpdated: () => panel.show(tabs.activity ? 'activity' : 'details'),
            showComments: tabs.comments ? () => panel.show('comments') : undefined,
          }}
        />
        {children(setScrolled)}
      </section>
      <Collapsible open={!!tabs && panel.open} className="shrink-0">
        <CollapsibleContent className="relative h-full overflow-hidden data-open:animate-details-in data-closed:pointer-events-none data-closed:animate-details-out md:w-72">
          {tabs && (
            <Suspense fallback={<WorkspaceDetailsSidebarSkeleton />}>
              <DetailsSidebar {...panel.controls} pages={tabs} tab={panel.tab} onTabChange={panel.select} />
            </Suspense>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
