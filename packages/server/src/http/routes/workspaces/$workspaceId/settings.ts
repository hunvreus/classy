import { workspaceConfigSchema } from '@classy/contracts/workspace-config'
import { defineEndpoint } from '@/server/http/endpoint'
import { z } from 'zod'

import { type ApiParamsContext, json, parseJsonBody, requireSession, withApiHandler } from '@/server/api'
import { getWorkspaceSettingsForUser, updateWorkspaceSettingsForUser } from '@/server/workspace/settings'

const updateWorkspaceSettingsBodySchema = z.object({
  config: workspaceConfigSchema.optional(),
  handle: z.string().trim().min(3).max(39).nullable().optional(),
  image: z.string().trim().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(120).optional(),
})

export const endpoint = defineEndpoint('/api/workspaces/:workspaceId/settings', {
  GET: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    return json(await getWorkspaceSettingsForUser(session.user.id, params.workspaceId))
  }),
  PATCH: withApiHandler<ApiParamsContext<{ workspaceId: string }>>(async ({ params, request }) => {
    const session = await requireSession(request.headers)
    const body = await parseJsonBody(request, updateWorkspaceSettingsBodySchema)
    return json(await updateWorkspaceSettingsForUser(session.user.id, params.workspaceId, body))
  }),
})
