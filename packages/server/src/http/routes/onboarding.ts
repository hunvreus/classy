import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { saveOnboardingForUser } from '@/server/onboarding/service'

const onboardingBodySchema = z.object({ action: z.literal('complete') }).strict()

export const endpoint = defineEndpoint('/api/onboarding', {
  POST: withApiHandler(async ({ request }) => {
    const session = await requireSession(request.headers)
    await parseJsonBody(request, onboardingBodySchema)
    return json(await saveOnboardingForUser(session.user.id))
  }),
})
