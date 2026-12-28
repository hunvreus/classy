import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { getProfileForUser, updateProfileForUser } from '@/server/profile/service'

const updateUserBodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  handle: z.string().trim().min(3).max(39).optional(),
  image: z.string().trim().min(1).nullable().optional(),
}).refine(input => Object.keys(input).length > 0, 'Provide at least one profile field')

export const endpoint = defineEndpoint('/api/user', {
  GET: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    return json(await getProfileForUser(session.user.id))
  }),
  PATCH: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateUserBodySchema)
    return json(await updateProfileForUser(session.user.id, body))
  }),
})
