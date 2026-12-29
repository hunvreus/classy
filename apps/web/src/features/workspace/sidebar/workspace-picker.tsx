import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Plus, Settings } from '@/components/icons'
import { ReadFeedback } from '@/components/read-feedback'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { AddWorkspaceDialog } from '@/features/workspace/add-workspace-dialog'
import { desktop } from '@/lib/desktop'
import type { WorkspaceData } from '@/lib/workspace/types'
import { workspaceListQuery } from '../state/queries'
import { WorkspaceMenu } from './workspace-menu'

type WorkspacePickerProps = {
  workspace: WorkspaceData['workspace']
  canManageWorkspace: boolean
  onCreateWorkspace: (name: string, handle: string) => Promise<void>
}

export function WorkspacePicker({ workspace, canManageWorkspace, onCreateWorkspace }: WorkspacePickerProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const list = useQuery(workspaceListQuery(workspace.id))
  const workspaces = list.data?.workspaces ?? []
  // A shared workspace may be accessible by link but absent from the list.
  const choices = workspaces.some(item => item.id === workspace.id) ? workspaces : [...workspaces, workspace]
  const local = desktop()?.classyLocal
  return (
    <>
      <WorkspaceMenu
        activeWorkspaceId={workspace.id}
        workspaces={choices}
        onLocal={local && (() => void local())}
        settings={(canManageWorkspace || local) && (
          <DropdownMenuItem asChild>
            <Link params={{ workspaceId: workspace.id }} to="/settings/workspaces/$workspaceId">
              <Settings />Settings
            </Link>
          </DropdownMenuItem>
        )}
      >
        {(list.isPending || list.isError) && <ReadFeedback query={list} />}
        <DropdownMenuItem onSelect={() => setDialogOpen(true)}><Plus />Add workspace</DropdownMenuItem>
      </WorkspaceMenu>
      <AddWorkspaceDialog onCreate={onCreateWorkspace} onOpenChange={setDialogOpen} open={dialogOpen} />
    </>
  )
}
