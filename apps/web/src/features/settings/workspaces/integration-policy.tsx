import { ConnectTools } from './connect-tools'
import { WorkspaceConnections } from './workspace-connections'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Label } from '@/components/ui/label'
import { SettingsRow } from '@/features/settings/settings-row'
import type { WorkspaceOptions } from './use-workspace-config'

const policies = ['disabled', 'view', 'edit'] as const
const labels = { disabled: 'Disabled', view: 'Read only', edit: 'Read and edit' }

export function IntegrationPolicy({ workspaceId, config, save, saving }: WorkspaceOptions) {
  return (
    <>
      <section className="space-y-4">
        <h2 className="text-base font-semibold">API &amp; MCP</h2>
        <ConnectTools />
        <div className="divide-y rounded-lg border bg-card">
          <SettingsRow
            label={
              <>
                <Label htmlFor="integrations">External access</Label>
                <p className="text-sm text-muted-foreground">
                  Set the maximum access for MCP apps and personal API keys in this workspace.
                </p>
              </>
            }
          >
            <Select
              value={config.integrations ?? 'edit'}
              disabled={saving}
              onValueChange={(value) => {
                const next = policies.find((policy) => policy === value)
                if (next) save({ integrations: next })
              }}
            >
              <SelectTrigger id="integrations" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {policies.map((value) => (
                    <SelectItem key={value} value={value}>
                      {labels[value]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingsRow>
        </div>
      </section>
      <WorkspaceConnections key={workspaceId} id={workspaceId} />
      <section className="space-y-4">
        <h2 className="text-base font-semibold">File sync</h2>
        <div className="rounded-lg border bg-card">
          <SettingsRow
            controlClassName="flex md:justify-end"
            label={
              <>
                <Label htmlFor="local-sync">Allow file sync</Label>
                <p className="text-sm text-muted-foreground">
                  Let members sync workspace files to their computers.
                </p>
              </>
            }
          >
            <Switch
              id="local-sync"
              checked={config.localSync !== false}
              disabled={saving}
              onCheckedChange={localSync => save({ localSync })}
            />
          </SettingsRow>
        </div>
      </section>
    </>
  )
}
