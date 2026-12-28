import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { json, withApiHandler } from '@/server/api'
import { searchAgentResources } from '@/server/agents/api'
import { requireAgentContext } from '@/server/agents/service'

const resourceTypeSchema = z.enum(['note', 'folder', 'file'])

export const endpoint = defineEndpoint('/api/agent/search', {
  GET: withApiHandler(async ({ request }) => {
    const context = await requireAgentContext(request)
    const url = new URL(request.url)
    const type = resourceTypeSchema.safeParse(url.searchParams.get('type')).data ?? null
    const limit = parseOptionalInt(url.searchParams.get('limit'))

    return json(await searchAgentResources(context, {
      limit,
      q: url.searchParams.get('q'),
      type,
    }))
  }),
})

function parseOptionalInt(value: string | null) {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}
