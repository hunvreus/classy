import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Plus, Settings } from '@/components/icons'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { AddWorkspaceDialog } from '@/features/workspace/add-workspace-dialog'
import { desktop } from '@/lib/desktop'
import type { WorkspaceData } from '@/lib/workspace/types'
import { WorkspaceMenu } from './workspace-menu'

type WorkspacePickerProps = {
  activeWorkspaceId: string
  canManageWorkspace: boolean
  workspaces: WorkspaceData['workspaces']
  onCreateWorkspace: (name: string, handle: string) => Promise<void>
}

export function WorkspacePicker({ activeWorkspaceId, canManageWorkspace, workspaces, onCreateWorkspace }: WorkspacePickerProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const local = desktop()?.classyLocal
  return (
    <>
      <WorkspaceMenu
        activeWorkspaceId={activeWorkspaceId}
        workspaces={workspaces}
        onLocal={local && (() => void local())}
        settings={(canManageWorkspace || local) && (
          <DropdownMenuItem asChild>
            <Link params={{ workspaceId: activeWorkspaceId }} to="/settings/workspaces/$workspaceId">
              <Settings />Settings
            </Link>
          </DropdownMenuItem>
        )}
      >
        <DropdownMenuItem onSelect={() => setDialogOpen(true)}><Plus />Add workspace</DropdownMenuItem>
      </WorkspaceMenu>
      <AddWorkspaceDialog onCreate={onCreateWorkspace} onOpenChange={setDialogOpen} open={dialogOpen} />
    </>
  )
}
