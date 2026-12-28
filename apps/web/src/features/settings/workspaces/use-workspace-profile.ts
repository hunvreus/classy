import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getHttpErrorDisplay } from '@/lib/http'
import { toast } from 'sonner'

import { queryKeys } from '@/lib/query'
import { replaceLastAppPathWorkspaceHandle } from '@/lib/app-navigation'
import { clearRouteWorkspace } from '@/lib/route-guard-cache'
import type { WorkspaceMetadata } from '@/lib/workspace/types'
import {
  updateWorkspaceSettings,
  uploadWorkspaceAvatar,
  type WorkspaceSettings,
} from '@/lib/workspace/api'

type ProfileChange =
  | { field: 'name' | 'handle'; value: string }
  | { field: 'image'; file: File | null }

export function useWorkspaceProfileController(
  workspace: WorkspaceSettings['workspace'],
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (change: ProfileChange) => {
      if (change.field === 'image' && change.file) {
        return { image: await uploadWorkspaceAvatar(workspace.id, change.file) }
      }
      const patch = change.field === 'image' ? { image: null } : { [change.field]: change.value.trim() }
      const next = await updateWorkspaceSettings(workspace.id, patch)
      if (change.field === 'name') return { name: next.workspace.name }
      if (change.field === 'handle') return { handle: next.workspace.handle }
      return { image: next.workspace.image }
    },
    onError: (error) => {
      const { title, description, requestId } = getHttpErrorDisplay(error)
      toast.error(title, { description: requestId ? description + ' Request ID: ' + requestId : description })
    },
    onSuccess: (next) => {
      const previousHandle = workspace.handle
      queryClient.setQueryData<WorkspaceSettings>(queryKeys.workspaceSettings(workspace.id), (current) =>
        current && { ...current, workspace: { ...current.workspace, ...next } },
      )
      queryClient.setQueryData<WorkspaceMetadata>(queryKeys.workspaceView(workspace.id), (current) =>
        current && { ...current, workspace: { ...current.workspace, ...next } },
      )
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaceView(workspace.id) })
      if (next.handle && previousHandle !== next.handle) {
        clearRouteWorkspace(previousHandle)
        replaceLastAppPathWorkspaceHandle(previousHandle, next.handle)
      }
      clearRouteWorkspace(next.handle ?? previousHandle)
      toast.success('Workspace profile saved.')
    },
  })
}
