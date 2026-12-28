import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { ReadFeedback } from '@/components/read-feedback'
import { deployment } from '@/lib/deployment'
import { timePerf } from '@/lib/perf'
import { queryKeys } from '@/lib/query'
import { loadWorkspaceSettings, type WorkspaceSettings } from '@/lib/workspace/api'
import { FileSync } from './file-sync'
import { IntegrationPolicy } from './integration-policy'
import { useWorkspaceConfig } from './use-workspace-config'
import { WorkspaceBanner } from './workspace-banner'
import { WorkspaceDangerZone } from './workspace-danger-zone'
import { WorkspaceDetailLoading } from './workspace-detail-loading'
import { WorkspaceFileSettingsSection } from './workspace-file-settings-section'
import { WorkspaceImportsSection } from './workspace-imports-section'
import { WorkspaceMembersSection } from './workspace-members-section'
import { WorkspacePreferencesSection } from './workspace-preferences-section'
import { WorkspaceProfileSection } from './workspace-profile-section'

type WorkspaceDetailPageProps = {
  userId: string
  workspaceId: string
}

export function WorkspaceDetailPage({ userId, workspaceId }: WorkspaceDetailPageProps) {
  const settingsQuery = useQuery({
    queryFn: () => timePerf('settings.query.workspace-detail', { workspaceId }, () => loadWorkspaceSettings(workspaceId)),
    queryKey: queryKeys.workspaceSettings(workspaceId),
  })
  const { data, isPending } = settingsQuery
  const workspace = data?.workspace

  return (
    <div className="min-w-0 space-y-10">
      <section className="scroll-mt-6 space-y-2" id="overview">
        <h1 className="text-2xl font-semibold">
          {workspace?.name ? `Settings for "${workspace.name}"` : 'Settings'}
        </h1>
        <p className="text-sm text-muted-foreground">Manage workspace profile, members, integrations, and files.</p>
      </section>

      {isPending ? <WorkspaceDetailLoading /> : (
        <>
          <ReadFeedback query={settingsQuery} emptyTitle={!workspace ? 'Workspace not found' : undefined} />
          {data && <WorkspaceDetails key={data.workspace.id} data={data} userId={userId} />}
        </>
      )}
    </div>
  )
}

function WorkspaceDetails({ data, userId }: { data: WorkspaceSettings; userId: string }) {
  const [error, setError] = useState<string | null>(null)
  const { workspace, role } = data
  const canManage = role === 'owner' || role === 'admin'

  return (
    <>
      {workspace.default && (
        <WorkspaceBanner title="This is your default workspace" illustration="workspace">
          You can’t leave or delete this workspace. Its handle matches your account handle and can be changed in account settings.
        </WorkspaceBanner>
      )}
      {role === 'owner' && <WorkspaceProfileSection workspace={workspace} />}
      {deployment.Workspace && <deployment.Workspace placement="settings" workspaceId={workspace.id} />}
      {canManage && (
        <>
          <WorkspaceMembersSection data={data} sessionUserId={userId} setError={setError} />
          <WorkspaceConfiguration workspace={workspace} userId={userId} />
        </>
      )}
      <WorkspacePreferencesSection workspaceId={workspace.id} />
      <FileSync workspace={workspace.id} allowed={workspace.config.localSync !== false} />
      {canManage && <WorkspaceImportsSection workspaceId={workspace.id} />}
      <WorkspaceDangerZone workspace={workspace} role={role} setError={setError} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  )
}

function WorkspaceConfiguration({ workspace, userId }: {
  workspace: WorkspaceSettings['workspace']
  userId: string
}) {
  const options = useWorkspaceConfig(workspace, userId)
  return (
    <>
      <IntegrationPolicy {...options} />
      <WorkspaceFileSettingsSection {...options} />
    </>
  )
}
