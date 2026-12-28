import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { mergeSettings, useConfigUpdates } from '@/lib/config-updates'
import { queryKeys } from '@/lib/query'
import { updateWorkspaceSettings, type WorkspaceSettings } from '@/lib/workspace/settings-api'

export type WorkspaceOptions = ReturnType<typeof useWorkspaceConfig>

export function useWorkspaceConfig(workspace: WorkspaceSettings['workspace'], userId: string) {
  const client = useQueryClient()
  const workspaceId = workspace.id
  const queryKey = queryKeys.workspaceSettings(workspaceId)
  const id = `settings:${userId}:${workspaceId}`
  const changes = useConfigUpdates(id, workspace.config, async patch => {
    const showStatus = patch.files || patch.links
    if (showStatus) toast.loading('Saving settings…', { id })
    try {
      await updateWorkspaceSettings(workspaceId, { config: patch }, userId)
    } catch (error) {
      if (showStatus) toast.dismiss(id)
      throw error
    }
    await client.cancelQueries({ queryKey })
    client.setQueryData<WorkspaceSettings>(queryKey, current => current && {
      ...current,
      workspace: { ...current.workspace, config: mergeSettings(current.workspace.config, patch) },
    })
    void client.invalidateQueries({ queryKey: queryKeys.workspaceView(workspaceId) })
    if (patch.integrations) void client.invalidateQueries({ queryKey: ['workspaceConnections', workspaceId] })
    if (showStatus) toast.success('Settings saved.', { duration: 1500, id })
  })
  return { workspaceId, ...changes }
}
