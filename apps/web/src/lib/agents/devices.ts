import { fetchJson } from '@/lib/http'

export type SyncDevice = { id: string; name: string; createdAt: string; scopes: string }

export const listSyncDevices = () => fetchJson<SyncDevice[]>('/api/sync/devices')

export function addSyncDevice(workspace: string, name: string) {
  return fetchJson<{ id: string; token: string }>(
    '/api/sync/trees/' + encodeURIComponent(workspace) + '/devices',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    },
  )
}

export const revokeSyncDevice = (id: string) =>
  fetchJson<void>('/api/sync/devices/' + encodeURIComponent(id), { method: 'DELETE' })
