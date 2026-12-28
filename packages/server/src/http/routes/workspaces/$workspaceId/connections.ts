import { z } from 'zod'
import { defineEndpoint } from '@/server/http/endpoint'
import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { listWorkspaceConnections, setConnectionBlock } from '@/server/workspace/connections'

type Context = ApiParamsContext<{ workspaceId: string }>
const block = z.object({ id: z.string().min(1), blocked: z.boolean() })

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/connections', {
  GET: withApiHandler<Context>(async ({ params, request }) => {
    const { user } = await requireSession(request.headers)
    const connections = await listWorkspaceConnections(user.id, params.workspaceId)
    return json({ connections }, { headers: { 'Cache-Control': 'no-store' } })
  }),
  PATCH: withApiHandler<Context>(async ({ params, request }) => {
    const { user } = await requireSession(request.headers)
    const body = await parseJsonBody(request, block)
    return json(await setConnectionBlock(user.id, params.workspaceId, body))
  }),
})
