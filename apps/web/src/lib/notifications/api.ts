import type { NotificationAction, NotificationType } from '@classy/contracts/notifications'
import { fetchJson } from '@/lib/http'

export type Notification = {
  id: string
  userId: string
  workspaceId: string | null
  type: string
  title: string
  body: string | null
  actionUrl: string | null
  resourceType: string | null
  resourceId: string | null
  data: Record<string, unknown>
  readAt: string | null
  archivedAt: string | null
  createdAt: string
}

export type NotificationSetting = {
  app: boolean
  email: boolean
  type: NotificationType
  updatedAt: string | null
}

export function listNotifications() {
  return fetchJson<{
    notifications: Array<Notification>
    settings: Array<NotificationSetting>
  }>('/api/user/notifications')
}

export function markNotificationsRead(notificationIds?: string[]) {
  const action: NotificationAction = notificationIds ? { action: 'readMany', notificationIds } : { action: 'readAll' }
  return fetchJson<{ ok: true }>('/api/user/notifications', {
    body: JSON.stringify(action),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}
