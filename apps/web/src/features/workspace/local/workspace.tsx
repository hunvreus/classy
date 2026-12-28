import { useEffect, useRef, useState } from 'react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { LogIn, Settings } from '@/components/icons'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  Sidebar, SidebarContent, SidebarInset, useSidebar,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import { WorkspaceSidebars } from '../sidebars'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import type { DesktopHost } from '@/lib/desktop'
import { matchesShortcut } from '@/lib/editor/shortcuts'
import { EmptyIllustration } from '../empty-illustration'
import { WorkspaceSidebarHeader, WorkspaceSidebarFooter, type SidebarFooterOptions } from '../sidebar/navigation'
import { WorkspaceMenu } from '../sidebar/workspace-menu'
import { LocalSearch } from './search'
import { OpenLocal } from './open'
import { WorkspaceContentSkeleton, WorkspaceHeaderSkeleton } from '../page/skeleton'
import { useSidebarScroll } from '../scroll'
import { ShortcutsDialog, WorkspaceShortcuts } from '../shortcuts'
import { LocalDocument } from './document'
import { LocalSidebar } from './sidebar'
import { CopyLocalFile, type Destination, type LocalAccount } from './copy-dialog'
import type { Disk } from './files'
import { useLocalFiles, type CloseRequest, type Intent, type LocalFiles } from './use-local-files'
import { LocalPreferences, useLocalPreferences } from './preferences'

type Props = {
  disk: Disk
  intent?: Intent
  close?: CloseRequest
  account?: LocalAccount
  accountPending: boolean
  destination: (workspace: string) => Promise<Destination>
  workspace: (path?: string) => Promise<void>
  signOut: () => Promise<void>
  server: DesktopHost
}

function SidebarSelection({ selection }: Pick<LocalFiles, 'selection'>) {
  const { isMobile, setOpenMobile, setOpen } = useSidebar()
  useEffect(() => {
    if (!selection) return
    if (isMobile) setOpenMobile(selection.entry.folder)
    else if (selection.entry.folder) setOpen(true)
  }, [selection])
  return null
}

export function LocalWorkspace({ disk, intent, close, account, accountPending, destination, workspace, signOut, server }: Props) {
  const local = useLocalFiles(disk, intent, close)
  const settings = useLocalPreferences()
  const [page, setPage] = useState<'settings' | 'search' | 'help' | null>(null)
  const { contentScrolled, attachContent, moreBelow } = useSidebarScroll()
  const [mobile, setMobile] = useState(false)
  const previous = useRef<string>(undefined)
  const navigate = (path?: string) => local.leave(() => workspace(path))
  const signIn = () => void navigate()

  const preferences = () => page === 'settings' ? window.scrollTo(0, 0) : setPage('settings')
  const footer: SidebarFooterOptions = {
    server,
    account: account ? {
      currentUser: { ...account.profile, id: account.user },
      onSettings: preferences,
      onSignOut: () => void local.leave(signOut),
    } : { onSettings: preferences, onSignIn: signIn },
  }

  useEffect(() => {
    if (page) setMobile(false)
  }, [page])

  useEffect(() => { setMobile(false) }, [local.opened])

  useEffect(() => {
    if (!intent || previous.current === intent.id) return
    previous.current = intent.id
    setPage(intent.action === 'preferences' ? 'settings' : null)
  }, [intent])

  useEffect(() => {
    function drop(event: Event) {
      if (!(event instanceof CustomEvent)) return
      const [x, y] = event.detail
      const point = { x: x / devicePixelRatio, y: y / devicePixelRatio }
      const target = document.elementFromPoint(point.x, point.y)
      if (!page && target && !target.dispatchEvent(new CustomEvent('insert-local-files', {
        detail: point, bubbles: true, cancelable: true,
      }))) return
      setPage(null)
      local.pick('drop')
    }
    window.addEventListener('classy-local-drop', drop)
    return () => window.removeEventListener('classy-local-drop', drop)
  })

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (document.querySelector('[role=dialog], [role=alertdialog]')) return
      const action = matchesShortcut(event, 'preferences') ? 'preferences'
        : matchesShortcut(event, 'newNote') ? 'newNote'
        : matchesShortcut(event, 'openFile') ? 'file'
        : matchesShortcut(event, 'openFolder') ? 'folder'
        : matchesShortcut(event, 'saveFile') ? 'save'
        : matchesShortcut(event, 'saveAs') ? 'saveAs' : null
      if (!action) return
      event.preventDefault()
      if (event.repeat) return
      setPage(action === 'preferences' ? 'settings' : null)
      if (action !== 'preferences') local.command(action)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  return (
    <>
      <div hidden={page === 'settings'}>
        <WorkspaceSidebars storageKey="classy:local-sidebar" openMobile={mobile} onOpenMobileChange={setMobile}>
          <SidebarSelection selection={local.selection} />
          {!page && <WorkspaceShortcuts onHelp={() => setPage('help')} onSearch={() => setPage('search')} />}
          {page === 'search' && (
            <LocalSearch local={local} close={() => setPage(null)} settings={preferences} help={() => setPage('help')} />
          )}
          <Sidebar>
            <WorkspaceSidebarHeader
              scrolled={contentScrolled}
              onSearch={() => setPage('search')}
              picker={(
                <WorkspaceMenu workspaces={account?.items ?? []} onWorkspace={handle => void navigate('/' + handle)}>
                  {account ? (
                    <DropdownMenuItem onSelect={() => void navigate('/settings/workspaces')}><Settings />Manage workspaces</DropdownMenuItem>
                  ) : !accountPending && (
                    <DropdownMenuItem onSelect={signIn}><LogIn />Sign in</DropdownMenuItem>
                  )}
                </WorkspaceMenu>
              )}
            >
              <OpenLocal sidebar local={local} />
            </WorkspaceSidebarHeader>
            <SidebarContent ref={attachContent}>
              <div className="flex shrink-0 flex-col">
                <LocalSidebar local={local} />
              </div>
            </SidebarContent>
            <WorkspaceSidebarFooter {...footer} moreBelow={moreBelow} onOpenShortcuts={() => setPage('help')} />
          </Sidebar>
          <SidebarInset className="flex h-svh min-h-0 min-w-0 flex-col overflow-hidden">
            {local.active ? (
              <LocalDocument local={local} file={local.active} preferences={settings.preferences} />
            ) : local.slowRead ? (
              <div role="status" aria-label="Opening local file…" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <WorkspaceHeaderSkeleton />
                <WorkspaceContentSkeleton />
              </div>
            ) : (
              <>
                <header className="flex h-11 items-center gap-2 px-3"><SidebarTrigger /></header>
                <main className="flex min-h-0 flex-1 overflow-auto pb-11">
                  <Empty className="my-auto">
                    <EmptyHeader>
                      <EmptyIllustration kind="workspace" />
                      <EmptyTitle aria-level={1} role="heading">Local files</EmptyTitle>
                      <EmptyDescription>Drop files or folders here. Your files stay on this computer.</EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent className="flex-row flex-wrap justify-center gap-2">
                      <OpenLocal local={local} />
                    </EmptyContent>
                  </Empty>
                </main>
              </>
            )}
          </SidebarInset>
        </WorkspaceSidebars>
      </div>
      {page === 'settings' && <LocalPreferences settings={settings} workspaces={account?.items} back={() => setPage(null)} navigate={navigate} footer={footer} />}
      {page === 'help' && <ShortcutsDialog local onOpenChange={() => setPage(null)} />}
      {local.prompt && <UnsavedChanges prompt={local.prompt} />}
      {local.copy && account?.items.length ? (
        <CopyLocalFile local={local} entry={local.copy} account={account} load={destination} navigate={navigate} />
      ) : local.copy ? (
        <Dialog open onOpenChange={() => local.setCopy(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Copy to workspace</DialogTitle>
              <DialogDescription>{account ? 'Create a workspace first.' : 'Sign in to choose a workspace. The original stays on this computer.'}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => local.setCopy(null)}>Cancel</Button>
              <Button onClick={() => { local.setCopy(null); void navigate() }}>{account ? 'Go to Classy' : 'Sign in'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}

function UnsavedChanges({ prompt }: { prompt: NonNullable<LocalFiles['prompt']> }) {
  const previous = useRef<HTMLElement | null>(null)
  return (
    <AlertDialog open>
      <AlertDialogContent
        onOpenAutoFocus={() => {
          const active = document.activeElement
          if (active instanceof HTMLElement) previous.current = active
        }}
        onCloseAutoFocus={event => {
          if (document.activeElement !== document.body || !previous.current?.isConnected) return
          event.preventDefault()
          previous.current.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={() => prompt.answer('cancel')}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Save changes?</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            Your changes to {prompt.name} will be lost if you discard them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction variant="destructive" className="sm:mr-auto" onClick={() => prompt.answer('discard')}>Discard</AlertDialogAction>
          <AlertDialogCancel onClick={() => prompt.answer('cancel')}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => prompt.answer('save')}>Save</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
