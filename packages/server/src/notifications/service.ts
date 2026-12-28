import { inList } from '@/db/lists'
import { notificationTypes, type NotificationAction, type NotificationType } from '@classy/contracts/notifications'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { db } from '@/db'
import { exportArtifacts, notifications, notificationSettings } from '@/db/app-schema'
import { stableWorkspacePath } from '@/server/workspace/address'
import { publishUserEvent } from '@/server/user/events'

export type { NotificationType }

/**
 * Lists active notifications for a user.
 * Side effects: none.
 */
export async function listNotificationsForUser(userId: string) {
  const rows = await db.query.notifications.findMany({
    where: and(eq(notifications.userId, userId), isNull(notifications.archivedAt)),
    orderBy: (table, { desc }) => [desc(table.createdAt)],
    limit: 100,
  })
  const exportIds = rows
    .map((row) => row.resourceType === 'export' ? row.resourceId : null)
    .filter((id): id is string => Boolean(id))

  const exports = !exportIds.length ? [] : await db.query.exportArtifacts.findMany({
    where: inArray(exportArtifacts.id, exportIds),
  })
  const exportsById = new Map(exports.map((row) => [row.id, row]))

  return rows.map((row) => {
    // Already delivered inbox entries can still contain the previous handle.
    if (row.workspaceId && row.actionUrl && (
      row.type === 'workspace.invited' || row.type === 'resource.shared' ||
      row.type === 'comment.mention' || row.type === 'comment.reply'
    )) {
      return { ...row, actionUrl: stableWorkspacePath(row.workspaceId, row.actionUrl) }
    }
    if (row.resourceType !== 'export' || !row.resourceId) {
      return row
    }
    const artifact = exportsById.get(row.resourceId)
    if (!artifact) {
      return row
    }
    return {
      ...row,
      title: `Export for "${artifact.name}" ready`,
    }
  })
}

// The automatic timer passes the displayed IDs. Only the explicit "Mark
// all as read" action may include unseen notifications.
async function markRead(userId: string, ids?: string[]) {
  await db.update(notifications)
    .set({ readAt: new Date().toISOString() })
    .where(and(
      eq(notifications.userId, userId),
      isNull(notifications.archivedAt),
      isNull(notifications.readAt),
      ids ? inList(notifications.id, ids) : undefined,
    ))
  publishUserEvent({ type: 'notifications.invalidate', userId })
}

/**
 * Archives one notification for its owner.
 * Side effects: updates one notification row and wakes active user sessions.
 */
async function archiveNotificationForUser(userId: string, notificationId: string) {
  await db
    .update(notifications)
    .set({ archivedAt: new Date().toISOString() })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId), isNull(notifications.archivedAt)))

  publishUserEvent({ type: 'notifications.invalidate', userId })
}

/**
 * Applies one user notification action.
 * Side effects: updates notification rows or settings and may wake active user sessions.
 */
export async function applyNotificationActionForUser(userId: string, input: NotificationAction) {
  switch (input.action) {
    case 'read': return markRead(userId, [input.notificationId])
    case 'readMany': return markRead(userId, input.notificationIds)
    case 'readAll': return markRead(userId)
    case 'archive': return archiveNotificationForUser(userId, input.notificationId)
    case 'setting': return updateNotificationSettingForUser(userId, input)
  }
}

/**
 * Returns whether a notification type should send email.
 * Missing settings default to enabled.
 */
export async function shouldEmailNotification(userId: string, type: NotificationType) {
  const row = await db.query.notificationSettings.findFirst({
    where: and(eq(notificationSettings.userId, userId), eq(notificationSettings.type, type)),
  })

  return row?.email ?? true
}

/**
 * Returns whether a notification type should appear in app.
 * Missing settings default to enabled.
 */
export async function shouldAppNotification(userId: string, type: NotificationType) {
  const row = await db.query.notificationSettings.findFirst({
    where: and(eq(notificationSettings.userId, userId), eq(notificationSettings.type, type)),
  })

  return row?.app ?? true
}

/**
 * Lists notification delivery settings, defaulting missing rows to enabled.
 * Side effects: none.
 */
export async function listNotificationSettingsForUser(userId: string) {
  const rows = await db.query.notificationSettings.findMany({
    where: eq(notificationSettings.userId, userId),
  })
  const byType = new Map(rows.map((row) => [row.type, row]))

  return notificationTypes.map((type) => {
    const row = byType.get(type)
    return {
      type,
      app: row?.app ?? true,
      email: row?.email ?? true,
      updatedAt: row?.updatedAt ?? null,
    }
  })
}

/**
 * Updates one notification delivery setting for a user.
 * Side effects: upserts one settings row.
 */
async function updateNotificationSettingForUser(
  userId: string,
  input: { app?: boolean; email?: boolean; type: NotificationType },
) {
  const { type, app, email } = input
  const updatedAt = new Date().toISOString()
  await db.insert(notificationSettings)
    .values({ userId, type, app, email, updatedAt })
    .onConflictDoUpdate({
      target: [notificationSettings.userId, notificationSettings.type],
      set: { app, email, updatedAt },
    })
  publishUserEvent({ type: 'notifications.invalidate', userId })
}
