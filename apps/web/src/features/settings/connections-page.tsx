import { PersonalAgents } from '@/features/agents/personal-agents'
import { SyncDevices } from '@/features/agents/sync-devices'

export function ConnectionsPage() {
  return (
    <div className="space-y-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">Connections</h1>
        <p className="text-sm text-muted-foreground">
          Manage the apps, API keys and devices connected to your account.
        </p>
      </header>

      <PersonalAgents />
      <SyncDevices />
    </div>
  )
}
