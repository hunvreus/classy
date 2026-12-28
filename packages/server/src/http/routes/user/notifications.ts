import { notificationAction } from '@classy/contracts/notifications'
import { defineEndpoint } from '@/server/http/endpoint'

import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import {
  applyNotificationActionForUser,
  listNotificationsForUser,
  listNotificationSettingsForUser,
} from '@/server/notifications/service'

export const endpoint = defineEndpoint('/api/user/notifications', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json({
      notifications: await listNotificationsForUser(session.user.id),
      settings: await listNotificationSettingsForUser(session.user.id),
    })
  }),
  POST: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, notificationAction)
    await applyNotificationActionForUser(session.user.id, body)
    return json({ ok: true })
  }),
})
