import { defineEndpoint } from '@/server/http/endpoint'

import { json, withApiHandler } from '@/server/api'
import { getAgentMe } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

export const endpoint = defineEndpoint('/api/agent/me', {
  GET: withApiHandler(async ({ request }) => {
    const context = await requireAgentContext(request)
    return json(await getAgentMe(context))
  }),
})
