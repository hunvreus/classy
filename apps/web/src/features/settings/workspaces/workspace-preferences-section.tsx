import { ReadFeedback } from '@/components/read-feedback'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { SettingsRow } from '@/features/settings/settings-row'
import { useEditorPreferences } from '@/lib/editor/preferences'

type WorkspacePreferencesSectionProps = {
  workspaceId: string
}

export function WorkspacePreferencesSection({ workspaceId }: WorkspacePreferencesSectionProps) {
  const {
    preferences,
    profile,
    setWorkspaceSidebarPreferences,
  } = useEditorPreferences()
  const sidebarPreferences = preferences.sidebar.workspaces[workspaceId]
  const showFavorites = sidebarPreferences?.showFavorites ?? true

  return (
    <section className="scroll-mt-6 space-y-4" id="sidebar">
      <h2 className="text-base font-semibold">Sidebar</h2>
      <ReadFeedback query={profile} />
      {profile.data && <div className="divide-y gap-0 rounded-lg border bg-card">
        <SettingsRow
          controlClassName="md:flex md:justify-end"
          label={
            <>
              <Label htmlFor="show-favorites-section">Show favorites section</Label>
              <p className="text-sm text-muted-foreground">Show favorited notes, folders, and files in this workspace sidebar.</p>
            </>
          }
        >
          <Switch
            checked={showFavorites}
            id="show-favorites-section"
            onCheckedChange={(checked) => {
              setWorkspaceSidebarPreferences(workspaceId, { showFavorites: checked })
            }}
          />
        </SettingsRow>
      </div>}
    </section>
  )
}
