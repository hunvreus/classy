import { SettingsRow } from '@/features/settings/settings-row'
import { SetupGuide } from './setup-guide'
import { Plus } from '@/components/icons'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReadFeedback } from '@/components/read-feedback'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { addSyncDevice, listSyncDevices, revokeSyncDevice, type SyncDevice } from '@/lib/agents/devices'
import { queryKeys } from '@/lib/query'
import { listWorkspaces } from '@/lib/workspace/settings-api'
import { reportAgentError } from './action-error'

const queryKey = ['sync-devices'] as const

export function SyncDevices() {
  const devices = useQuery({ queryKey, queryFn: listSyncDevices })
  const [action, setAction] = useState<SyncDevice | 'add'>()
  return (
    <section className="@container space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Synced devices</h2>
        <div className="flex items-center gap-2">
          <SetupGuide topic="sync" />
          <Button size="sm" variant="outline" onClick={() => setAction('add')}>
            <Plus data-icon="inline-start" />
            Add device
          </Button>
        </div>
      </div>
      <div className="divide-y rounded-lg border bg-card">
        <ReadFeedback query={devices} emptyTitle={devices.data?.length ? undefined : 'No devices yet'} />
        {!!devices.data?.length && (
          <ul aria-label="Synced devices" className="divide-y">
            {devices.data.map((device) => {
              const [kind, , folder] = device.scopes.split(':')
              return (
                <li key={device.id}>
                  <SettingsRow
                    label={
                      <>
                        <p className="truncate text-sm font-medium" title={device.name}>
                          {device.name}
                        </p>
                        <p className="text-sm text-muted-foreground" title={device.scopes}>
                          {kind === 'note' ? 'Single note' : folder ? 'Folder' : 'Workspace'} · Added{' '}
                          {new Date(device.createdAt).toLocaleDateString()}
                        </p>
                      </>
                    }
                    controlClassName="md:flex md:justify-end"
                  >
                    <Button
                      variant="destructive"
                      aria-label={'Revoke ' + device.name}
                      onClick={() => setAction(device)}
                    >
                      Revoke
                    </Button>
                  </SettingsRow>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      {action && <DeviceDialog action={action} close={() => setAction(undefined)} />}
    </section>
  )
}

function DeviceDialog({ action, close }: { action: 'add' | SyncDevice; close: () => void }) {
  const client = useQueryClient()
  const [workspace, setWorkspace] = useState('')
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const spaces = useQuery({
    queryKey: queryKeys.workspaces(),
    queryFn: listWorkspaces,
    enabled: action === 'add',
  })
  const choices = spaces.data?.workspaces.filter((ws) => ws.role) ?? []
  const save = useMutation({
    mutationFn: async () => {
      if (action === 'add') return (await addSyncDevice(workspace, name.trim())).token
      await revokeSyncDevice(action.id)
      return ''
    },
    onError: reportAgentError,
    onSuccess: (value) => {
      void client.invalidateQueries({ queryKey })
      if (value) setToken(value)
      else close()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {token
              ? 'Device token'
              : action === 'add'
                ? 'Add device'
                : 'Revoke ' + action.name + '?'}
          </DialogTitle>
          <DialogDescription>
            {token
              ? 'Copy this token now and paste it into the app or terminal that requested it. You won’t see it again.'
              : action === 'add'
                ? 'Classy Editor connects automatically. Only create a token if a sync app you trust asks for one. It can read and edit the selected workspace until you revoke access.'
                : 'This device will stop syncing. Files already downloaded remain on the device.'}
          </DialogDescription>
        </DialogHeader>
        {token ? (
          <Input aria-label="Device token" readOnly value={token} onFocus={(e) => e.target.select()} />
        ) : (
          action === 'add' && (
            <>
              <label className="grid gap-2 text-sm">
                Device name
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </label>
              <ReadFeedback
                query={spaces}
                emptyTitle={choices.length ? undefined : 'No workspaces available'}
              />
              <label className="grid gap-2 text-sm">
                Workspace
                <NativeSelect value={workspace} onChange={(e) => setWorkspace(e.target.value)}>
                  <NativeSelectOption value="">Select workspace</NativeSelectOption>
                  {choices.map((ws) => (
                    <NativeSelectOption key={ws.id} value={ws.id}>
                      {ws.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            </>
          )
        )}
        <DialogFooter>
          <Button variant={token ? 'outline' : 'ghost'} disabled={save.isPending} onClick={close}>
            {token ? 'Done' : 'Cancel'}
          </Button>
          {!token && (
            <Button
              variant={action === 'add' ? 'default' : 'destructive'}
              disabled={
                save.isPending ||
                (action === 'add' && (!name.trim() || !choices.some((ws) => ws.id === workspace)))
              }
              onClick={() => save.mutate()}
            >
              {action === 'add' ? 'Add device' : 'Revoke'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
