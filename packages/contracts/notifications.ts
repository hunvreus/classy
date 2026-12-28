import { z } from 'zod'

export const notificationTypes = [
  'export.completed',
  'import.completed',
  'workspace.invited',
  'resource.shared',
  'comment.mention',
  'comment.reply',
] as const

export type NotificationType = typeof notificationTypes[number]

export const notificationAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), notificationId: z.string().min(1) }),
  z.object({ action: z.literal('readMany'), notificationIds: z.array(z.string().min(1)).min(1).max(100) }),
  z.object({ action: z.literal('readAll') }),
  z.object({ action: z.literal('archive'), notificationId: z.string().min(1) }),
  z.object({
    action: z.literal('setting'), type: z.enum(notificationTypes),
    app: z.boolean().optional(), email: z.boolean().optional(),
  }).refine(input => input.app !== undefined || input.email !== undefined, 'Choose a notification channel'),
])

export type NotificationAction = z.infer<typeof notificationAction>
