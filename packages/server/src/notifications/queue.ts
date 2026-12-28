import { z } from 'zod'

import { createQueuedJobRow } from '@/server/jobs/service'

export const deliverySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('export'), exportId: z.string() }),
  z.object({ kind: z.literal('pending'), inviteId: z.string() }),
  z.object({
    kind: z.literal('member'), workspaceId: z.string(), userId: z.string(),
    invitedByUserId: z.string(), createdAt: z.string(), email: z.boolean(),
  }),
  z.object({ kind: z.literal('share'), shareId: z.string(), email: z.boolean() }),
  z.object({ kind: z.literal('comment'), messageId: z.string(), userId: z.string(), mention: z.boolean() }),
])

export function deliveryJob(payload: z.infer<typeof deliverySchema>) {
  return createQueuedJobRow({ queue: 'email', type: 'notification.deliver', payload })
}
